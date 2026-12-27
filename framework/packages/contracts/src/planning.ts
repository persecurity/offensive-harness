import { z } from "zod";
import { PublicId } from "./evidence.js";
import { TestPlan } from "./tree.js";
import { redact } from "./redaction.js";

const requirement = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((s) => redact(s) === s, "Remove sensitive values from the requirement");
const subject = z.object({ id: PublicId, requirement }).strict();
const fixture = z.enum(["mask-email", "trim-text", "count-rows"]);
export const PlanBrief = z
  .object({
    runId: PublicId,
    root: subject,
    requirements: z
      .array(
        subject.extend({ dependsOn: z.array(PublicId).default([]), fixture: fixture.optional() }),
      )
      .min(1),
  })
  .strict();
export type PlanBrief = z.infer<typeof PlanBrief>;

export const SyntheticCase = z
  .object({
    nodeId: PublicId,
    fixture,
    input: z.string().min(1).max(512),
    expected: z.string().min(1).max(512),
  })
  .strict();
export type SyntheticCase = z.infer<typeof SyntheticCase>;

export const PlanProposal = z
  .object({
    version: z.literal(1),
    plan: TestPlan,
    cases: z.array(SyntheticCase).min(1),
  })
  .strict()
  .superRefine(({ plan, cases }, ctx) => {
    const groups = new Set(plan.nodes.map((n) => n.parentId));
    const remaining = new Set(plan.nodes.filter((n) => !groups.has(n.id)).map((n) => n.id));
    for (const item of cases) {
      if (!remaining.delete(item.nodeId))
        ctx.addIssue({ code: "custom", message: "Expected exactly one case per leaf" });
    }
    if (remaining.size)
      ctx.addIssue({ code: "custom", message: "Missing cases for " + [...remaining].join(", ") });
  });
export type PlanProposal = z.infer<typeof PlanProposal>;
