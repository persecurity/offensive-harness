import { z } from "zod";

/** Stable identifier. */
export const Id = z.string().min(1).describe("Stable identifier");
/** ISO-8601 UTC timestamp. */
export const Timestamp = z.string().datetime().describe("ISO-8601 UTC timestamp");
export const Url = z.string().url();
export const Semver = z.string().regex(/^\d+\.\d+\.\d+$/);
export const Cost = z.number().nonnegative().describe("Cost in USD");

/** A routed model id, e.g. `openrouter/deepseek/deepseek-v4.1-flash`. */
export const ModelId = z.string().min(1).describe("Routed model id, e.g. openrouter/<vendor>/<model>");
export const Provider = z.string().default("openrouter").describe("Routing provider (OpenRouter default)");

/** Risk class of an action (governs approvals). */
export const ActionRisk = z.enum(["read", "changing", "destructive"]);
export type ActionRisk = z.infer<typeof ActionRisk>;

/** Semantic action verbs (what an action *means*; used by the approval policy). */
export const SemanticAction = z.enum([
  "read",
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
]);
export type SemanticAction = z.infer<typeof SemanticAction>;

/** Low-level browser driver primitives. */
export const DriverAction = z.enum([
  "goto",
  "click",
  "type",
  "clear",
  "select",
  "hover",
  "drag",
  "upload",
  "press",
  "scroll",
  "waitFor",
  "readText",
  "readDom",
  "screenshot",
]);
export type DriverAction = z.infer<typeof DriverAction>;

export const DriverActionStep = z.object({
  action: DriverAction,
  /** SelectorProfile element name (never a raw selector). */
  element: z.string().optional(),
  value: z.string().optional(),
  risk: ActionRisk.optional(),
});
export type DriverActionStep = z.infer<typeof DriverActionStep>;
