import { z } from "zod";
import { EvidenceQuality } from "./review.js";
import { PublicId, Digest, Pointer } from "./evidence.js";
import { TestStatus } from "./tree.js";
import { redact } from "./redaction.js";

const version = z.number().int().positive().safe();
const count = z.number().int().nonnegative().safe();
const decision = z
  .object({
    id: PublicId,
    ts: z.string().datetime(),
    revision: version,
    outcome: z.enum(["passed", "failed", "inconclusive"]),
    attemptId: PublicId.optional(),
    evidenceVersion: version.optional(),
    stale: z.boolean(),
  })
  .strict();
const leaf = z
  .object({
    nodeId: PublicId,
    requirement: z
      .string()
      .min(1)
      .max(2048)
      .refine((v) => redact(v) === v),
    status: TestStatus,
    attemptId: PublicId.optional(),
    reservedAttemptId: PublicId.optional(),
    evidenceVersion: version.optional(),
    targetId: PublicId.optional(),
    scenarioId: PublicId.optional(),
    quality: EvidenceQuality,
    decisions: z.array(decision),
    currentDecision: PublicId.nullable(),
    history: z.array(
      z
        .object({
          attemptId: PublicId,
          evidenceVersion: version,
          evidenceIds: z.array(Digest).min(1),
        })
        .strict(),
    ),
    evidence: z.array(
      z
        .object({ id: Digest, observationId: Digest, pointer: Pointer, traceDigest: Digest })
        .strict(),
    ),
  })
  .strict();
export const ReviewReport = z
  .object({
    version: z.literal(1),
    runId: PublicId,
    revision: version,
    leaves: z.array(leaf).min(1),
    usage: z
      .object({
        calls: count,
        inputTokens: count.nullable(),
        outputTokens: count.nullable(),
        latencyMs: count,
        costUsd: z.number().finite().nonnegative().nullable(),
      })
      .strict(),
  })
  .strict();
export type ReviewReport = z.infer<typeof ReviewReport>;
