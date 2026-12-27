import { z } from "zod";
import { Digest, PublicId, Pointer, Observation } from "./evidence.js";

const version = z.number().int().positive().safe();
export const SearchDocument = z
  .object({
    id: Digest,
    runId: PublicId,
    nodeId: PublicId,
    requirement: z.string().min(1),
    attemptId: PublicId,
    evidenceVersion: version,
    observationId: Digest,
    evidenceId: Digest,
    kind: Observation.shape.kind,
    pointer: Pointer,
    traceDigest: Digest,
    redacted: z.boolean(),
    current: z.boolean(),
  })
  .strict();
export type SearchDocument = z.infer<typeof SearchDocument>;

export const IndexedReview = z
  .object({
    runId: PublicId,
    nodeId: PublicId,
    attemptId: PublicId,
    evidenceVersion: version,
    decisionId: PublicId,
    revision: version,
    outcome: z.enum(["passed", "failed", "inconclusive"]),
    stale: z.boolean(),
    ts: z.string().datetime(),
  })
  .strict();
export type IndexedReview = z.infer<typeof IndexedReview>;
