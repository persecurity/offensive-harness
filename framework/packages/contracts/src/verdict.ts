import { z } from "zod";
import { Id, ModelId, Timestamp } from "./common.js";
import { JudgeMode } from "./manifest.js";

export const CriterionResult = z.object({
  criterion: Id,
  pass: z.boolean(),
  score: z.number().min(0).max(1).optional(),
  rationale: z.string().default(""),
  evidence: z.array(z.string()).default([]),
});
export type CriterionResult = z.infer<typeof CriterionResult>;

export const LlmVerdict = z.object({
  model: ModelId,
  sample: z.number().int().nonnegative().default(0),
  passed: z.boolean(),
  rationale: z.string().default(""),
});
export type LlmVerdict = z.infer<typeof LlmVerdict>;

export const HumanReview = z.object({
  status: z.enum(["pending", "approved", "rejected"]),
  reviewer: z.string().optional(),
  note: z.string().optional(),
});
export type HumanReview = z.infer<typeof HumanReview>;

export const Verdict = z
  .object({
    attemptId: Id,
    mode: JudgeMode,
    passed: z.boolean(),
    score: z.number().min(0).max(1).optional(),
    automaticPassed: z.boolean().optional(),
    breakdown: z.array(CriterionResult).default([]),
    judges: z.array(LlmVerdict).default([]),
    /** Mandatory in v1 for a pass (ADR-0006). */
    humanReview: HumanReview.optional(),
    issuedAt: Timestamp,
  })
  .refine(
    (v) =>
      !v.passed ||
      (v.humanReview?.status === "approved" &&
        !!v.humanReview.reviewer?.trim() &&
        (v.mode === "human" || v.automaticPassed === true)),
    "A pass requires an identified human reviewer",
  );
export type Verdict = z.infer<typeof Verdict>;
