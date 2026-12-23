import { z } from "zod";
import { RunId } from "./manifest.js";
import { redact } from "./redaction.js";

export const PublicId = RunId.refine((s) => redact(s) === s, "Expected a public identifier");
export const Digest = z.string().regex(/^[a-f0-9]{64}$/);
export const Pointer = z
  .string()
  .regex(
    /^\/(?:(?:actions|snapshots|network|console|toolCalls)\/(?:0|[1-9]\d*)|finalOutput|error)$/,
  );
export const SourceRef = z
  .object({ runId: PublicId, attemptId: PublicId, traceDigest: Digest, pointer: Pointer })
  .strict();
export type SourceRef = z.infer<typeof SourceRef>;
export const Observation = z
  .object({
    id: Digest,
    kind: z.enum([
      "actions",
      "snapshots",
      "network",
      "console",
      "toolCalls",
      "finalOutput",
      "error",
    ]),
    sourceRef: SourceRef,
    redacted: z.boolean(),
  })
  .strict();
export type Observation = z.infer<typeof Observation>;
export const Evidence = z
  .object({
    id: Digest,
    observationId: Digest,
    digest: Digest,
    byteLength: z.number().int().positive().safe(),
    mediaType: z.literal("application/json"),
  })
  .strict();
export type Evidence = z.infer<typeof Evidence>;
export const EvidenceSet = z
  .object({
    runId: PublicId,
    nodeId: PublicId,
    attemptId: PublicId,
    evidenceVersion: z.number().int().positive().safe(),
    traceDigest: Digest,
    traceLength: z.number().int().positive().safe(),
    records: z.array(z.object({ observation: Observation, evidence: Evidence }).strict()).min(1),
  })
  .strict()
  .refine((set) => {
    const selected = new Set<string>();
    for (const { observation, evidence } of set.records) {
      const ref = observation.sourceRef;
      if (
        ref.runId !== set.runId ||
        ref.attemptId !== set.attemptId ||
        ref.traceDigest !== set.traceDigest ||
        observation.id !== evidence.observationId ||
        observation.kind !== ref.pointer.split("/")[1] ||
        selected.has(ref.pointer)
      )
        return false;
      selected.add(ref.pointer);
    }
    return true;
  }, "Invalid evidence links");
export type EvidenceSet = z.infer<typeof EvidenceSet>;
