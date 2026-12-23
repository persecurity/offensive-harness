import { it, expect } from "vitest";
import { SourceRef } from "@hydra/contracts";
import { parseEvidence } from "../src/index.js";

const ts = "2026-01-02T00:00:00Z";
const record = { ts, level: "info", text: "same" };
const input = {
  attemptId: "a",
  runId: "qa",
  targetId: "t",
  scenarioId: "s",
  surfaceId: "f",
  payloadId: "p",
  startedAt: ts,
  console: [record, record],
};

it("keeps different sources for the same bytes", () => {
  const { set, files } = parseEvidence(input, "test", 1);
  const [first, second] = set.records;
  expect(first!.evidence.digest).toBe(second!.evidence.digest);
  expect(first!.evidence.id).not.toBe(second!.evidence.id);
  expect(first!.observation.id).not.toBe(second!.observation.id);
  expect(files.size).toBe(2);
  expect(set.records.map((r) => r.observation.sourceRef.pointer)).toEqual([
    "/console/0",
    "/console/1",
  ]);
  expect(SourceRef.safeParse({ pointer: "/console/1" }).success).toBe(false);
});
it.each([
  "/console/2",
  "/console/00",
  "/console/-1",
  "/screenshots/0",
  "/finalOutput",
  "/__proto__",
])("rejects unresolved or unsupported pointer %s", (pointer) => {
  expect(() => parseEvidence(input, "leaf", 1, [pointer])).toThrow();
});
it("redacts structured text and omits unsafe inputs", () => {
  const { set, files } = parseEvidence(
    {
      ...input,
      finalOutput: '{"token":"private"}',
      screenshots: ["private.png"],
      video: "private",
      snapshots: [{ at: ts, html: "private", text: "safe" }],
      actions: [{ type: "type", risk: "read", ts, value: "private" }],
      toolCalls: [{ name: "sample", args: { secret: "private" }, result: "private" }],
    },
    "test",
    1,
  );
  for (const bytes of files.values()) expect(bytes.toString()).not.toContain("private");
  expect(set.records.find((r) => r.observation.kind === "finalOutput")?.observation.redacted).toBe(
    true,
  );
});
