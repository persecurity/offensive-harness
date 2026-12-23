import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import process from "node:process";
import console from "node:console";
import { launchDriver, DenyAllGate, TraceRecorder } from "../dist/index.js";

const dir = mkdtempSync(join(tmpdir(), "browser-stop-"));
process.env.HYDRA_CONTROL_DIR = dir;
const control = (command) =>
  JSON.parse(
    execFileSync(process.execPath, ["packages/cli/dist/bin.js", "control", command], {
      encoding: "utf8",
    }),
  );
const audit = [];
const launch = () =>
  launchDriver({
    scope: ["http://127.0.0.1/"],
    automationConsent: true,
    allowedActions: ["goto"],
    requireFor: [],
    gate: new DenyAllGate(),
    audit: (reason) => audit.push(reason),
    recorder: new TraceRecorder({
      attemptId: "a",
      runId: "r",
      targetId: "t",
      scenarioId: "s",
      surfaceId: "f",
      payloadId: "p",
    }),
    pacing: { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 },
  });
const drivers = [];
try {
  drivers.push(await launch());
  drivers.push(await launch());
  assert.equal(control("stop").stopped, true);
  for (let i = 0; i < 50 && audit.length < 2; i++) await wait(100);
  assert.deepEqual(audit, ["Global browser stop", "Global browser stop"]);
  await assert.rejects(launch(), /Global browser stop/);
  assert.equal(control("status").stopped, true);
  assert.equal(control("restart").stopped, false);
  for (const driver of drivers) {
    await assert.rejects(driver.goto("http://127.0.0.1/"), /stopped/);
    await assert.rejects(driver.close(), /Global browser stop/);
  }
  const fresh = await launch();
  await fresh.close();
  console.log("Browser stop and restart passed");
} finally {
  await Promise.allSettled(drivers.map((d) => d.close()));
  rmSync(dir, { recursive: true, force: true });
}
