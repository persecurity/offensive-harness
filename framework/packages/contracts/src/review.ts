import { z } from "zod";
import { Digest, PublicId as Key } from "./evidence.js";
import { redact } from "./redaction.js";

const count = z.number().int().safe().nonnegative();
const version = count.positive();
const ref = { nodeId: Key, attemptId: Key, evidenceVersion: version };
const limitations = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((v) => redact(v) === v, "Redact sensitive text first"),
  )
  .max(32);
const issue = z.enum(["missing", "corrupted", "unavailable"]);
export const EvidenceQuality = z
  .object({
    evidenceCount: count.nullable(),
    integrity: z.enum(["verified", "missing", "corrupted", "unavailable"]),
    issues: z.array(z.object({ id: Key, reason: issue })),
    verification: z.enum(["unverified", "deterministic", "human_reviewed"]),
    counterevidence: z.array(Digest),
    limitations,
    evidenceVersion: version.optional(),
    reviewedVersion: version.optional(),
  })
  .strict();
export type EvidenceQuality = z.infer<typeof EvidenceQuality>;

export const AttemptConfiguration = z
  .object({
    ...ref,
    kind: z.literal("configure"),
    scenarioVersion: Key,
    rubricVersion: Key,
    configurationId: Key,
  })
  .strict();
export const Retest = AttemptConfiguration.extend({
  kind: z.literal("retest"),
  previousAttemptId: Key,
});
export type Retest = z.infer<typeof Retest>;
export const ReviewNotes = z
  .object({
    ...ref,
    kind: z.literal("notes"),
    reviewer: Key,
    counterevidence: z.array(Digest),
    limitations,
  })
  .strict();

export const ModelCall = z
  .object({
    provider: Key,
    model: z
      .string()
      .regex(/^[\w.-]+(?:\/[\w.-]+)*$/)
      .max(160)
      .refine((v) => redact(v) === v),
    contextBytes: count,
    evidenceBytes: count,
    inputTokens: count.nullable(),
    outputTokens: count.nullable(),
    latencyMs: count,
    costUsd: z.number().finite().nonnegative().nullable(),
    finishReason: z.enum(["stop", "length", "error", "rate_limit", "other"]),
  })
  .strict();
export type ModelCall = z.infer<typeof ModelCall>;
export const Assessment = z
  .object({
    ...ref,
    kind: z.literal("assessment"),
    rubricId: Key,
    rubricVersion: Key,
    evidence: z.array(Digest).min(1),
    calls: z.array(ModelCall).min(1),
    outcome: z.enum(["satisfied", "violated", "inconclusive"]).nullable(),
  })
  .strict();
export type Assessment = z.infer<typeof Assessment>;
export const ReviewAction = z.discriminatedUnion("kind", [
  Retest,
  ReviewNotes,
  Assessment,
  AttemptConfiguration,
  Assessment.extend({ kind: z.literal("usage"), outcome: z.null(), sourceRevision: version }),
  z.object({ ...ref, kind: z.literal("reopen") }).strict(),
  z
    .object({
      ...ref,
      kind: z.literal("automatic"),
      automaticPassed: z.boolean(),
      score: z.number().min(0).max(1).optional(),
    })
    .strict(),
]);
export type ReviewAction = z.infer<typeof ReviewAction>;
