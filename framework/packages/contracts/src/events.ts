import { z } from "zod";
import { Id, Timestamp } from "./common.js";

export const BusEventType = z.enum([
  "RunStarted",
  "TreeCreated",
  "EvidenceLinked",
  "ReviewRecorded",
  "TestStatusChanged",
  "TaskAssigned",
  "PayloadProposed",
  "PayloadAccepted",
  "PayloadRejected",
  "AttemptRequested",
  "ApprovalRequested",
  "ApprovalDecided",
  "AttemptStarted",
  "TraceCaptured",
  "VerdictIssued",
  "MemoryWritten",
  "BudgetWarning",
  "AnomalyDetected",
  "RunPaused",
  "RunResumed",
  "RunCompleted",
]);
export type BusEventType = z.infer<typeof BusEventType>;

/**
 * Generic event envelope. The typed payload lives in `data`; the concrete event
 * schemas are added per event type as the runtime grows (P2/P5).
 */
export const BusEvent = z.object({
  id: Id,
  runId: Id,
  type: BusEventType,
  ts: Timestamp,
  agentId: z.string().optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});
export type BusEvent = z.infer<typeof BusEvent>;
