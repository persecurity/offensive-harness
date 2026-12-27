import { it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  utimesSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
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

let root: string;
const ids = { runId: "qa", attemptId: "a" };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "context-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it("keeps a browser failure after the cleanup", () => {
  const log = new ContextLog(root, ids);
  for (const state of ["failed", "closing", "closed"] as const) log.transition(state);
  expect(readContexts(root)).toMatchObject([{ state: "failed" }]);
});

it("recovers after a failed write", () => {
  vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
  const log = new ContextLog(root, ids);
  const dir = join(root, "contexts");
  const file = join(dir, readdirSync(dir)[0]!);
  // A directory at the target path makes the rename fail.
  rmSync(file);
  mkdirSync(file);
  log.activity("goto");
  expect(process.emitWarning).toHaveBeenCalledOnce();
  expect(readdirSync(dir)).toHaveLength(1);
  rmSync(file, { recursive: true });
  log.transition("closed");
  expect(readContexts(root)).toMatchObject([{ state: "closed" }]);
});

it("lists live contexts first and removes only old finished records", () => {
  const dir = join(root, "contexts");
  mkdirSync(dir);
  const names = Array.from({ length: 60 }, () => randomUUID() + ".json");
  names.forEach((name, i) => {
    const time = Date.now() - (i + 2) * 60_000;
    const row = { ...ids, id: name.slice(0, -5), budget: null, state: "closed", action: null };
    writeFileSync(
      join(dir, name),
      JSON.stringify({ ...row, approvalPending: false, updated: time }),
    );
    utimesSync(join(dir, name), time / 1000, time / 1000);
  });
  const orphan = join(dir, names[0] + ".x.tmp");
  writeFileSync(orphan, "");
  utimesSync(orphan, 1, 1);
  const log = new ContextLog(root, ids);
  const rows = readContexts(root);
  expect(rows[0]).toMatchObject({ state: "active" });
  expect(rows.slice(1).map((r) => r.id + ".json")).toEqual(names.slice(0, 50));
  expect(existsSync(orphan)).toBe(false);
  log.transition("closed");
});
