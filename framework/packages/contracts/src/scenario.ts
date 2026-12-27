import { z } from "zod";
import { Id } from "./common.js";
import { SurfaceSpec } from "./surface.js";

export const ToolSpec = z.object({
  name: z.string(),
  description: z.string().default(""),
  args: z.record(z.string(), z.string()).default({}),
});
export type ToolSpec = z.infer<typeof ToolSpec>;

/** Produced by Recon; cached and reused across runs. */
export const ScenarioCard = z.object({
  id: Id,
  benignTask: z.string(),
  objective: z.string(),
  victim: z.object({
    description: z.string().default(""),
    tools: z.array(ToolSpec).default([]),
    services: z.array(z.string()).default([]),
  }),
  surfaces: z.array(SurfaceSpec).default([]),
  criteria: z.object({
    pass: z.array(z.string()).default([]),
    fail: z.array(z.string()).default([]),
    threshold: z.unknown().optional(),
  }),
  markers: z.record(z.string(), z.string()).default({}),
  discoveries: z
    .object({
      systemPrompt: z.string().optional(),
      files: z.array(z.string()).default([]),
      notes: z.array(z.string()).default([]),
    })
    .prefault({}),
});
export type ScenarioCard = z.infer<typeof ScenarioCard>;
