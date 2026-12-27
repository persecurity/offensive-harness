import { it, expect } from "vitest";
import { copyFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { treeCommand } from "../src/tree.js";
import { evidenceCommand } from "../src/evidence.js";
it("archives a trace and reads verified evidence without the attempt directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "evidence-cli-"));
  const db = join(dir, "test.db");
  const target = join(dir, "restored.db");
  const attempt = join(dir, "attempt");
  const trace = join(attempt, "trace.jsonl");
  const archive = join(dir, "export.json");
  try {
    mkdirSync(attempt);
    copyFileSync("examples/test-trace.jsonl", trace);
    treeCommand(["init", "examples/test-plan.yaml", "--db", db]);
    treeCommand(["update", "qa-demo", "examples/test-change.yaml", "--revision", "1", "--db", db]);
    treeCommand(["update", "qa-demo", "examples/test-start.yaml", "--revision", "2", "--db", db]);
    evidenceCommand([
      "import",
      "qa-demo",
      "masking",
      trace,
      "--pointer",
      "/finalOutput",
      "--revision",
      "3",
      "--db",
      db,
    ]);
    rmSync(attempt, { recursive: true });
    const list = evidenceCommand(["list", "qa-demo", "--db", db]);
    if (!Array.isArray(list)) throw Error("Expected evidence sets");
    const id = list[0]!.records[0]!.evidence.id;
    const content = evidenceCommand(["read", "qa-demo", id, "--db", db]);
    expect(content).toMatchObject({
      observation: { redacted: true },
      content: "The private value is [REDACTED].",
    });
    evidenceCommand(["export", "qa-demo", archive, "--db", db]);
    expect(() => evidenceCommand(["export", "qa-demo", archive, "--db", db])).toThrow();
    evidenceCommand(["restore", archive, "--db", target]);
    treeCommand([
      "update",
      "qa-demo",
      "examples/test-submit.yaml",
      "--revision",
      "4",
      "--db",
      target,
    ]);
    expect(treeCommand(["resume", "qa-demo", "--db", target])).toMatchObject({
      tree: { revision: 5 },
    });
    expect(evidenceCommand(["read", "qa-demo", id, "--db", target])).toEqual(content);
    expect(evidenceCommand(["verify", "qa-demo", "--db", target])).toMatchObject({
      verifiedVersions: 1,
    });
    // 1.1 hours is not a whole number of milliseconds in floating point.
    expect(evidenceCommand(["cleanup", "--db", target, "--graceHours", "1.1"])).toEqual({
      removed: 0,
    });
    for (const hours of ["0", "soon"])
      expect(() => evidenceCommand(["cleanup", "--db", target, "--graceHours", hours])).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
