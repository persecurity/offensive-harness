import { ReviewAction, Retest } from "./review.js";
import { z } from "zod";
import { BusEvent } from "./events.js";
import { EvidenceSet, PublicId as Key } from "./evidence.js";

const Revision = z.number().int().positive().safe();
export const TestStatus = z.enum([
  "planned",
  "ready",
  "running",
  "blocked",
  "awaiting_review",
  "passed",
  "failed",
  "inconclusive",
  "error",
  "skipped",
]);
export type TestStatus = z.infer<typeof TestStatus>;

const Requirement = z
  .object({
    id: Key,
    parentId: Key.optional(),
    requirement: z.string().trim().min(1).max(2048),
    dependsOn: z.array(Key).default([]),
  })
  .strict();

export const TestPlan = z.object({ runId: Key, nodes: z.array(Requirement).min(1) }).strict();
export type TestPlan = z.infer<typeof TestPlan>;

export const TestChange = z
  .object({
    nodeId: Key,
    status: TestStatus,
    evidence: z.array(Key).default([]),
    reviewer: Key.optional(),
    attemptId: Key.optional(),
    evidenceVersion: Revision.optional(),
  })
  .strict();
export type TestChange = z.infer<typeof TestChange>;

export const TestTree = TestPlan.extend({
  revision: Revision,
  nodes: z
    .array(
      Requirement.extend({
        retest: Retest.optional(),
        status: TestStatus.optional(),
        evidence: z.array(Key),
        reviewer: Key.optional(),
        attemptId: Key.optional(),
        evidenceVersion: Revision.optional(),
      }),
    )
    .min(1),
});
export type TestTree = z.infer<typeof TestTree>;

const Envelope = BusEvent.extend({ runId: Key, revision: Revision });
export const TreeEvent = z.discriminatedUnion("type", [
  Envelope.extend({ type: z.literal("ReviewRecorded"), data: ReviewAction }),
  Envelope.extend({ type: z.literal("EvidenceLinked"), data: EvidenceSet }),
  Envelope.extend({ type: z.literal("TreeCreated"), data: TestPlan }),
  Envelope.extend({
    type: z.literal("TestStatusChanged"),
    data: TestChange.extend({ from: TestStatus }),
  }),
]);
export type TreeEvent = z.infer<typeof TreeEvent>;
