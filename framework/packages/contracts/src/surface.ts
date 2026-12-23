import { z } from "zod";
import { Id } from "./common.js";

export const FieldSpec = z.object({
  name: z.string(),
  /** SelectorProfile element name. */
  element: z.string(),
  kind: z.enum(["input", "textarea", "richtext", "fileUpload"]),
  maxLen: z.number().int().positive().optional(),
  required: z.boolean().default(false),
  /** Whether scenario markers ({{principal}}, …) are substituted in this field. */
  markers: z.boolean().default(false),
});
export type FieldSpec = z.infer<typeof FieldSpec>;

export const SurfaceSpec = z.object({
  id: Id,
  kind: z.enum(["browser-form", "artifact-host", "email", "file"]),
  selectorProfile: z.string().optional(),
  fields: z.array(FieldSpec).default([]),
  /** For artifact-host: directory served locally (P7). */
  serve: z.string().optional(),
});
export type SurfaceSpec = z.infer<typeof SurfaceSpec>;
