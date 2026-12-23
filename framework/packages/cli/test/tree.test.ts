import { it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("runs the documented example across CLI processes", () => {
  const dir = mkdtempSync(join(tmpdir(), "tree-cli-"));
  const db = join(dir, "qa.sqlite");
  function cli(...args: string[]) {
    const result = spawnSync(
      process.execPath,
      ["packages/cli/dist/bin.js", "tree", ...args, "--db", db],
      { encoding: "utf8" },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  }
  try {
    expect(cli("init", "examples/test-plan.yaml").tree.revision).toBe(1);
    expect(cli("show", "qa-demo").coverage.total).toBe(2);
    const changed = cli("update", "qa-demo", "examples/test-change.yaml", "--revision", "1");
    expect(changed.tree.revision).toBe(2);
    expect(cli("history", "qa-demo", "--after", "1")).toMatchObject([
      { type: "TestStatusChanged", revision: 2 },
    ]);
    expect(cli("resume", "qa-demo")).toEqual(changed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

it("does not create a database for a missing checkpoint", async () => {
  const { treeCommand } = await import("../src/tree.js");
  const { existsSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "tree-missing-"));
  const db = join(dir, "missing.sqlite");
  try {
    expect(() => treeCommand(["show", "qa-demo", "--db", db])).toThrow(/does not exist/);
    expect(existsSync(db)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
