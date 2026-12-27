import { it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TreeStore } from "@hydra/core";
import { planCommand } from "../src/plan.js";

let dir: string, db: string, file: string;
const brief = "examples/plan-brief.yaml";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "plan-"));
  db = join(dir, "test.db");
  file = join(dir, "proposal.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("checks, proposes, inspects and imports without loading execution or provider modules", async () => {
  const hook = join(dir, "guard.mjs");
  writeFileSync(
    hook,
    `import {registerHooks} from "node:module";
 registerHooks({resolve(name,context,next){
 if(["@hydra/execution","@hydra/judge","@hydra/memory","playwright","playwright-core"].includes(name))throw Error("Unexpected module "+name);
 return next(name,context);
 }});`,
  );
  function cli(...args: string[]) {
    const result = spawnSync(
      process.execPath,
      ["--import", hook, "packages/cli/dist/bin.js", "plan", ...args],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  }
  expect(cli("check", brief).gaps).toEqual([]);
  const p = cli("propose", brief);
  expect(p.cases[1]).toMatchObject({ fixture: "mask-email", expected: "***@example.invalid" });
  writeFileSync(file, JSON.stringify(p));
  expect(cli("inspect", file)).toMatchObject({ proposal: p, eligibleForReady: ["trim"] });
  expect(existsSync(db)).toBe(false);
  const tree = cli("import", file, "--db", db);
  expect(tree.revision).toBe(1);
  expect(tree.nodes.slice(1).map((n: { status: string }) => n.status)).toEqual([
    "planned",
    "planned",
    "planned",
  ]);
  await expect(planCommand(["import", file, "--db", db])).rejects.toThrow();
  const store = new TreeStore(db, { readOnly: true });
  try {
    expect(store.resume("local-review")).toEqual(tree);
    expect(store.history("local-review")).toEqual([
      expect.objectContaining({ type: "TreeCreated", data: p.plan }),
    ]);
  } finally {
    store.close();
  }
}, 15000);
it("rejects altered cases and invalid arguments before database creation", async () => {
  const p = await planCommand(["propose", brief]);
  if (!("version" in p)) throw Error("Expected proposal");
  p.cases[0]!.expected = "invalid";
  writeFileSync(file, JSON.stringify(p));
  await expect(planCommand(["import", file, "--db", db])).rejects.toThrow(/fixture/);
  await expect(planCommand(["inspect", file, "--db", db])).rejects.toThrow(/arguments/);
  await expect(planCommand(["import", file])).rejects.toThrow(/arguments/);
  expect(existsSync(db)).toBe(false);
});
