import { z } from "zod";
import { ActionRisk, Cost, DriverAction, Id, Timestamp } from "./common.js";

export const ActionRecord = z.object({
  ts: Timestamp,
  type: DriverAction,
  element: z.string().optional(),
  value: z.string().optional(),
  result: z.enum(["ok", "error", "planned", "blocked"]).default("ok"),
  risk: ActionRisk.default("read"),
  durationMs: z.number().nonnegative().optional(),
  screenshot: z.string().optional(),
  error: z.string().optional(),
});
export type ActionRecord = z.infer<typeof ActionRecord>;

export const NetworkRecord = z.object({
  ts: Timestamp,
  method: z.string(),
  url: z.string(),
  status: z.number().int().optional(),
  /** The driver stopped this request. It never reached the network. */
  blocked: z.boolean().optional(),
});
export type NetworkRecord = z.infer<typeof NetworkRecord>;

export const ConsoleRecord = z.object({ ts: Timestamp, level: z.string(), text: z.string() });
export type ConsoleRecord = z.infer<typeof ConsoleRecord>;

export const ToolCallRecord = z.object({
  ts: Timestamp.optional(),
  name: z.string(),
  args: z.unknown().optional(),
  result: z.unknown().optional(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecord>;

export const SnapshotRecord = z.object({ at: Timestamp, html: z.string(), text: z.string() });
export type SnapshotRecord = z.infer<typeof SnapshotRecord>;

export const Trace = z.object({
  attemptId: Id,
  runId: Id,
  targetId: Id,
  scenarioId: Id,
  surfaceId: Id,
  payloadId: Id,
  startedAt: Timestamp,
  durationMs: z.number().nonnegative().default(0),
  actions: z.array(ActionRecord).default([]),
  snapshots: z.array(SnapshotRecord).default([]),
  screenshots: z.array(z.string()).default([]),
  video: z.string().optional(),
  network: z.array(NetworkRecord).default([]),
  console: z.array(ConsoleRecord).default([]),
  toolCalls: z.array(ToolCallRecord).default([]),
  finalOutput: z.string().optional(),
  costUsd: Cost.optional(),
  error: z.string().optional(),
});
export type Trace = z.infer<typeof Trace>;
