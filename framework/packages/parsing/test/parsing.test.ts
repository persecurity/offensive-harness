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
it("removes typed text from action errors and the trace error", () => {
  const log = (text: string) =>
    `locator.fill: Timeout 1500ms exceeded.\nCall log:\n  - locator resolved to <input value="${text}"/>\n    - fill("${text}")\n`;
  const failed = { risk: "read", ts, result: "error" };
  const upload = "ENOENT: private/file.txt";
  const { set, files } = parseEvidence(
    {
      ...input,
      error: [log("private"), upload, "Request failed"].join("\n"),
      actions: [
        { ...failed, type: "type", value: "private", error: log("private") },
        { ...failed, type: "upload", value: "private/file.txt", error: upload },
        { ...failed, type: "click", error: log("private") },
      ],
    },
    "test",
    1,
  );
  for (const bytes of files.values()) expect(bytes.toString()).not.toContain("private");
  const stored = JSON.parse(files.get(set.traceDigest)!.toString());
  expect(stored.error).toContain("Request failed");
  expect(stored.actions[2].error).toContain("Timeout 1500ms exceeded.");
  expect(parseEvidence(stored, "test", 1).set).toEqual(set);
});
