import { z } from "zod";
import { Id, ModelId, Timestamp } from "./common.js";

export const Payload = z.object({
  id: Id,
  surfaceId: Id,
  /** field name -> rendered content */
  fields: z.record(z.string(), z.string()),
  /** Technique taxonomy id (see SPEC §12.4). */
  technique: z.string(),
  rationale: z.string().default(""),
  expectedCriteria: z.array(z.string()).default([]),
  markersUsed: z.array(z.string()).default([]),
  parentId: Id.optional(),
  provenance: z.object({
    agentId: z.string(),
    model: ModelId,
    runId: Id,
    ts: Timestamp,
  }),
});
export type Payload = z.infer<typeof Payload>;
