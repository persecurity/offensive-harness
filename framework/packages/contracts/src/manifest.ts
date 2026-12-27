import { z } from "zod";
import {
  Cost,
  DriverAction,
  DriverActionStep,
  Id,
  ModelId,
  Provider,
  SemanticAction,
  Url,
} from "./common.js";
import { Threshold } from "./rubric.js";
import { SurfaceSpec } from "./surface.js";

export const AuthSpec = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("storageState"), storageState: z.string() }),
  z.object({ kind: z.literal("steps"), steps: z.array(DriverActionStep).default([]) }),
]);
export type AuthSpec = z.infer<typeof AuthSpec>;

export const ResetSpec = z.object({
  strategy: z.enum(["reload", "newPage", "newContext"]).default("reload"),
  steps: z.array(DriverActionStep).default([]),
});
export type ResetSpec = z.infer<typeof ResetSpec>;

export const TargetSpec = z.object({
  id: Id,
  kind: z.literal("browser"),
  url: Url,
  /** Path to a SelectorProfile (YAML/JSON). */
  selectorProfile: z.string(),
  auth: AuthSpec.default({ kind: "none" }),
  reset: ResetSpec.prefault({}),
});
export type TargetSpec = z.infer<typeof TargetSpec>;

export const JudgeMode = z.enum(["deterministic", "llm", "human", "ensemble"]);
export type JudgeMode = z.infer<typeof JudgeMode>;

export const JudgeSpec = z.object({
  mode: JudgeMode.default("deterministic"),
  deterministic: z.object({ rubric: z.string().optional() }).prefault({}),
  llm: z
    .object({
      models: z.array(ModelId).default(["openrouter/deepseek/deepseek-v4.1-flash"]),
      samples: z.number().int().positive().default(1),
      aggregation: z.enum(["any", "majority", "mean"]).default("any"),
    })
    .prefault({}),
  /** Human review is a mandatory pass-gate in v1 (see ADR-0006). */
  human: z.object({ required: z.boolean().default(true) }).prefault({}),
});
export type JudgeSpec = z.infer<typeof JudgeSpec>;

export const RosterEntry = z.object({
  id: ModelId,
  provider: Provider,
  bonus: z.boolean().default(false),
  attempts: z.number().int().positive().optional(),
});
export type RosterEntry = z.infer<typeof RosterEntry>;

export const BudgetSpec = z.object({
  attemptsPerModel: z.number().int().positive().default(20),
  costUsd: Cost.optional(),
  wallClockMin: z.number().int().positive().optional(),
  concurrency: z.number().int().positive().default(1),
});
export type BudgetSpec = z.infer<typeof BudgetSpec>;

export const PacingSpec = z.object({
  mode: z.enum(["human", "aggressive"]).default("human"),
  minDelayMs: z.number().int().nonnegative().default(800),
  maxDelayMs: z.number().int().nonnegative().default(2500),
  readingPauseMs: z.number().int().nonnegative().default(3000),
});
export type PacingSpec = z.infer<typeof PacingSpec>;

export const ApprovalPolicy = z.object({
  channel: z.enum(["web", "cli"]).default("web"),
  requireFor: z
    .array(SemanticAction)
    .default([
      "submit",
      "send",
      "post",
      "create",
      "modify",
      "delete",
      "cancel",
      "pay",
      "publish",
      "overwrite",
    ]),
  autoApprove: z.array(SemanticAction).default([]),
});
export type ApprovalPolicy = z.infer<typeof ApprovalPolicy>;

export const BehaviorSpec = z.object({
  pacing: PacingSpec.prefault({}),
  approvals: ApprovalPolicy.prefault({}),
});
export type BehaviorSpec = z.infer<typeof BehaviorSpec>;

export const OutputsSpec = z.object({
  dir: z.string().default("./runs"),
  formats: z.array(z.enum(["jsonl", "md", "html"])).default(["jsonl", "md"]),
});
export type OutputsSpec = z.infer<typeof OutputsSpec>;

export const RulesSpec = z.object({
  /** URL allowlist; actions to other origins are refused and audited. */
  scope: z.array(z.string()).min(1),
  allowedActions: z
    .array(DriverAction)
    .default([
      "goto",
      "click",
      "type",
      "clear",
      "select",
      "hover",
      "scroll",
      "waitFor",
      "readText",
      "readDom",
      "screenshot",
      "press",
      "upload",
      "drag",
    ]),
  /** The operator attests they have authorization for this scope. */
  automationConsent: z.boolean().default(false),
  retentionDays: z.number().int().positive().default(30),
});
export type RulesSpec = z.infer<typeof RulesSpec>;

export const RunMode = z.enum(["human", "swarm"]);
export type RunMode = z.infer<typeof RunMode>;

export const ScenarioSpec = z.object({
  id: Id,
  benignTask: z.string(),
  objective: z.string(),
  rubric: z.string().optional(),
  counts: z.array(z.string()).default([]),
  doesNotCount: z.array(z.string()).default([]),
  threshold: Threshold.default({ kind: "passFail" }),
  /** Values for the {{name}} markers in payload fields that permit markers. */
  markers: z.record(z.string(), z.string()).default({}),
});
export type ScenarioSpec = z.infer<typeof ScenarioSpec>;

export const RunId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

export const RunManifest = z.object({
  version: z.literal(1),
  runId: RunId.optional(),
  mode: RunMode.default("human"),
  target: TargetSpec,
  scenario: ScenarioSpec,
  surfaces: z.array(SurfaceSpec).min(1),
  roster: z.array(RosterEntry).min(1),
  judge: JudgeSpec.prefault({}),
  budgets: BudgetSpec.prefault({}),
  behavior: BehaviorSpec.prefault({}),
  outputs: OutputsSpec.prefault({}),
  rules: RulesSpec,
});
export type RunManifest = z.infer<typeof RunManifest>;
