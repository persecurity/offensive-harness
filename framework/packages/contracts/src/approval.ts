import { z } from "zod";
import { ActionRisk, Id, SemanticAction, Timestamp } from "./common.js";

export const ApprovalStatus = z.enum(["pending", "approved", "denied", "expired"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const ApprovalRequest = z.object({
  id: Id,
  runId: Id,
  attemptId: Id.optional(),
  action: z.object({
    type: SemanticAction,
    element: z.string().optional(),
    params: z.unknown().optional(),
  }),
  risk: ActionRisk,
  status: ApprovalStatus.default("pending"),
  requestedAt: Timestamp,
  decidedBy: z.string().optional(),
  decidedAt: Timestamp.optional(),
  note: z.string().optional(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequest>;
