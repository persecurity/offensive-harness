import { describe, it, expect } from "vitest";
import { createTree, changeStatus, coverage } from "../src/index.js";
import { TestStatus, TestTree } from "@hydra/contracts";

const node = (id: string, parentId?: string, dependsOn: string[] = []) => ({
  id,
  parentId,
  dependsOn,
  requirement: id,
});
const root = node("root");
const leaf = node("a", "root");
const second = node("b", "root", ["a"]);
const make = () => createTree({ runId: "qa", nodes: [second, root, leaf] });
function move(tree: TestTree, status: TestStatus, nodeId = "a", extra = {}) {
  return changeStatus(tree, { nodeId, status, ...extra });
}

describe("test hierarchy", () => {
  it.each(
    [
      [root, leaf, leaf],
      [root, node("other")],
      [root, node("a", "z")],
      [root, node("a", "b"), node("b", "a")],
      [root, second],
      [root, second, node("a", "root", ["b"])],
      [root, node("a", "root", ["root"])],
      [node("root", undefined, ["a"]), leaf],
      [root, leaf, node("b", "root", ["a", "a"])],
    ].map((nodes) => ({ nodes })),
  )("rejects malformed graph %#", ({ nodes }) => {
    expect(() => createTree({ runId: "qa", nodes })).toThrow();
  });
  it("accepts unsorted plans and protects group nodes", () => {
    const tree = make();
    expect(TestTree.safeParse(tree).success).toBe(true);
    expect(coverage(tree)).toMatchObject({ total: 2, reviewed: 0 });
    expect(() => move(tree, "ready", "root")).toThrow(/leaf/);
    expect(() => move(tree, "ready", "b")).toThrow(/dependency/);
    expect(() => move(tree, "passed")).toThrow();
    expect(() => move(tree, "ready", "unknown")).toThrow();
  });
  it("requires evidence and an identified reviewer", () => {
    const tree = make();
    const start = move(move(tree, "ready"), "running");
    expect(tree.revision).toBe(1);
    expect(() => move(start, "passed")).toThrow();
    expect(() => move(start, "awaiting_review")).toThrow(/evidence/);
    const pending = move(start, "awaiting_review", "a", { evidence: ["ev1", "ev1"] });
    expect(() => move(pending, "passed")).toThrow(/reviewer/);
    const approved = move(pending, "passed", "a", { reviewer: "alice" });
    expect(approved.nodes[2]?.evidence).toEqual(["ev1"]);
    expect(coverage(approved).reviewed).toBe(1);
    expect(move(approved, "ready", "b").revision).toBe(6);
    expect(() => move(approved, "running")).toThrow();
    const failed = move(pending, "failed", "a", { reviewer: "alice" });
    expect(() => move(failed, "ready", "b")).toThrow();
  });
  it.each(["error", "blocked", "inconclusive"] as const)(
    "keeps %s distinct from failure",
    (status) => {
      const next = move(move(move(make(), "ready"), "running"), status);
      expect(coverage(next).reviewed).toBe(0);
      expect(move(next, "ready").nodes[2]?.status).toBe("ready");
      expect(() => move(move(next, "skipped"), "ready")).toThrow();
    },
  );
});
