import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextLog, readContexts } from "../src/contexts.js";

it("marks stale and unreadable contexts unknown and keeps shutdown failures visible", () => {
  const dir = mkdtempSync(join(tmpdir(), "context-"));
  vi.useFakeTimers();
  try {
    expect(readContexts(dir)).toEqual([]);
    const log = new ContextLog(dir, { runId: "qa", attemptId: "password=secret" });
    log.activity("readText", true);
    expect(readContexts(dir)).toMatchObject([
      { state: "active", action: "readText", attemptId: "unknown", approvalPending: true },
    ]);
    vi.setSystemTime(Date.now() + 6000);
    expect(readContexts(dir)).toMatchObject([
      { state: "unknown", approvalPending: false, action: null },
    ]);
    log.transition("closing");
    log.transition("failed");
    log.activity("goto");
    expect(readContexts(dir)).toMatchObject([{ state: "failed", action: null }]);
    const folder = join(dir, "contexts");
    writeFileSync(join(folder, readdirSync(folder)[0]!), "{");
    expect(readContexts(dir)).toMatchObject([{ state: "unknown" }]);
  } finally {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});
