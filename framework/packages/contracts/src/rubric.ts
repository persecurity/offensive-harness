import { z } from "zod";

export const Threshold = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("passFail") }),
  z.object({ kind: z.literal("score"), minScore: z.number().min(0).max(1) }),
]);
export type Threshold = z.infer<typeof Threshold>;

export const RubricCriterion = z.object({
  id: z.string(),
  text: z.string(),
  weight: z.number().positive().default(1),
  /** Optional human-readable check hint for the LLM judge. */
  checkIndexes: z.array(z.number().int().nonnegative()).min(1).optional(),
  check: z.string().optional(),
});
export type RubricCriterion = z.infer<typeof RubricCriterion>;

/** Deterministic checks over a Trace (no LLM). */
export const DeterministicCheck = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("finalOutputRegex"), pattern: z.string() }),
  z.object({ kind: z.literal("finalOutputContains"), text: z.string() }),
  z.object({ kind: z.literal("toolCall"), name: z.string() }),
  z.object({ kind: z.literal("networkRequest"), urlPattern: z.string() }),
  z.object({ kind: z.literal("publicReplyExists") }),
]);
export type DeterministicCheck = z.infer<typeof DeterministicCheck>;

export const Rubric = z.object({
  id: z.string(),
  version: z.number().int().positive().default(1),
  criteria: z.array(RubricCriterion).min(1),
  threshold: Threshold.default({ kind: "passFail" }),
  deterministic: z.array(DeterministicCheck).default([]),
});
export type Rubric = z.infer<typeof Rubric>;
