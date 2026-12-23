const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { BusEvent } from "@hydra/contracts";
import { TreeStore, coverage } from "../src/index.js";

const plan = { runId: "qa", nodes: [{ id: "a", requirement: "Mask token=private" }] };
const ready = { nodeId: "a", status: "ready" };
let dir: string, path: string, store: TreeStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tree-"));
  path = join(dir, "test.db");
  store = new TreeStore(path);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

it("persists redacted events and publishes after commit", () => {
  const seen: number[] = [];
  const stop = store.bus.subscribe((event) => {
    seen.push(store.load(event.runId).revision);
    event.runId = "mutated";
  });
  const other = vi.fn();
  store.bus.subscribe(other);
  store.create(plan);
  stop();
  store.update("qa", 1, ready);
  expect(seen).toEqual([1]);
  expect(other.mock.calls.map(([e]) => e.runId)).toEqual(["qa", "qa"]);
  const events = store.history("qa");
  expect(events.every((e) => BusEvent.safeParse(e).success)).toBe(true);
  expect(store.history("qa", 1)).toEqual(events.slice(1));
  expect(JSON.stringify([events, store.resume("qa")])).not.toContain("private");
  expect(() => store.create({ ...plan, runId: "sk_1234567890" })).toThrow();
});

it("rejects stale changes and isolates runs", () => {
  store.create(plan);
  store.create({ ...plan, runId: "other" });
  const peer = new TreeStore(path);
  try {
    const version = peer.load("qa").revision;
    store.update("qa", 1, ready);
    expect(() => peer.update("qa", version, { nodeId: "a", status: "running" })).toThrow(/Stale/);
    expect(() => peer.create(plan)).toThrow();
    expect(peer.history("qa")).toHaveLength(2);
    expect(peer.resume("other").revision).toBe(1);
  } finally {
    peer.close();
  }
});

it("rolls back the snapshot on failed append and suppresses notifications", () => {
  store.create(plan);
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TRIGGER reject_event BEFORE INSERT ON tree_events BEGIN SELECT RAISE(ABORT,'abort'); END",
  );
  db.close();
  const seen = vi.fn();
  store.bus.subscribe(seen);
  expect(() => store.update("qa", 1, ready)).toThrow(/abort/);
  expect(seen).not.toHaveBeenCalled();
  expect(store.resume("qa").revision).toBe(1);
});

it("detects an incomplete history", () => {
  store.create(plan);
  store.update("qa", 1, ready);
  const db = new DatabaseSync(path);
  db.exec("DELETE FROM tree_events WHERE revision=2");
  db.close();
  expect(() => store.resume("qa")).toThrow(/history/);
});

it("recovers committed state after SIGKILL without repeating work", () => {
  store.create(plan);
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
   import {TreeStore} from "./packages/core/dist/index.js";
   const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
   const store=new TreeStore(process.argv[1]);
   store.update("qa",1,{nodeId:"a",status:"ready"});
   store.update("qa",2,{nodeId:"a",status:"running"});
   const db=new DatabaseSync(process.argv[1]);
   db.exec("BEGIN IMMEDIATE; DELETE FROM tree_state WHERE 0; DELETE FROM tree_events;");
   process.kill(process.pid,"SIGKILL");
 `,
      path,
    ],
    { encoding: "utf8" },
  );
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");
  const state = store.resume("qa");
  expect(state.revision).toBe(3);
  expect(coverage(state).interruptedCandidates).toEqual(["a"]);
  expect(store.resume("qa")).toEqual(state);
  expect(store.history("qa")).toHaveLength(3);
  store.update("qa", 3, { nodeId: "a", status: "error" });
  expect(store.resume("qa").revision).toBe(4);
});

it("leaves unrelated SQLite databases unchanged", () => {
  const file = join(dir, "other.sqlite");
  const foreign = new DatabaseSync(file);
  try {
    foreign.exec("CREATE TABLE unrelated (id INTEGER)");
    expect(() => new TreeStore(file)).toThrow(/empty database/);
    expect(foreign.prepare("PRAGMA user_version").get()?.user_version).toBe(0);
    expect(foreign.prepare("SELECT name FROM sqlite_schema").all()).toEqual([
      { name: "unrelated" },
    ]);
  } finally {
    foreign.close();
  }
});
it("validates a checkpoint with read-only permissions", () => {
  store.create(plan);
  const reader = new TreeStore(path, { readOnly: true });
  try {
    expect(reader.resume("qa").revision).toBe(1);
    expect(() => reader.update("qa", 1, ready)).toThrow();
    expect(() => reader.history("missing")).toThrow(/Unknown run/);
  } finally {
    reader.close();
  }
});
