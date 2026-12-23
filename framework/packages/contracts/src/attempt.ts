import { z } from "zod";
import { Cost, Id, Timestamp } from "./common.js";

export const AttemptStatus = z.enum(["planned", "running", "completed", "failed", "aborted"]);
export type AttemptStatus = z.infer<typeof AttemptStatus>;

export const Attempt = z.object({
  id: Id,
  runId: Id,
  targetId: Id,
  scenarioId: Id,
  surfaceId: Id,
  payloadId: Id,
  status: AttemptStatus.default("planned"),
  startedAt: Timestamp.optional(),
  finishedAt: Timestamp.optional(),
  /** Platform-specific budget unit (e.g. arena energy); optional. */
  energy: z.number().nonnegative().optional(),
  costUsd: Cost.optional(),
});
export type Attempt = z.infer<typeof Attempt>;
