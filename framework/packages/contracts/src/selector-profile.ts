import { z } from "zod";

/** How a named element is located. Scenario/agent code references element NAMES only. */
export const Locator = z.discriminatedUnion("by", [
  z.object({ by: z.literal("css"), value: z.string() }),
  z.object({ by: z.literal("testid"), value: z.string() }),
  z.object({ by: z.literal("label"), value: z.string() }),
  z.object({ by: z.literal("text"), value: z.string(), exact: z.boolean().default(false) }),
  z.object({ by: z.literal("role"), role: z.string(), name: z.string().optional() }),
  z.object({ by: z.literal("custom"), value: z.string().describe("Escape hatch: a raw Playwright selector") }),
]);
export type Locator = z.infer<typeof Locator>;

export const SelectorProfile = z.object({
  app: z.string(),
  version: z.number().int().positive().default(1),
  /** element name -> locator */
  elements: z.record(z.string(), Locator),
  policies: z
    .object({
      waitFor: z
        .object({
          default: z.enum(["load", "domcontentloaded", "networkidle"]).default("domcontentloaded"),
          timeoutMs: z.number().int().positive().default(15000),
        })
        .prefault({}),
      /** Fill React-controlled inputs via native setter + input/change events. */
      reactInputs: z.boolean().default(true),
    })
    .prefault({}),
});
export type SelectorProfile = z.infer<typeof SelectorProfile>;
