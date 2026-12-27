import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";
import console from "node:console";
import { chromium } from "playwright";
import { launchDriver, TraceRecorder } from "../dist/index.js";
import { monitor } from "../../cli/dist/monitor.js";
import { planCommand } from "../../cli/dist/plan.js";
import { treeCommand } from "../../cli/dist/tree.js";
import { writeFileSync } from "node:fs";
const dir = mkdtempSync(join(tmpdir(), "monitor-"));
process.env.HYDRA_CONTROL_DIR = dir;
const db = join(dir, "test.db");
const file = join(dir, "plan.json");
const drivers = [];
let ui, service, deny;
try {
  writeFileSync(file, JSON.stringify(await planCommand(["propose", "examples/plan-brief.yaml"])));
  await planCommand(["import", file, "--db", db]);
  service = await monitor(["local-review", "--db", db]);
  ui = await chromium
    .launch({
      executablePath: process.env.HYDRA_BROWSER_EXECUTABLE,
      channel: process.env.HYDRA_BROWSER_CHANNEL,
    })
    .catch(() => chromium.launch({ channel: "chrome" }));
  const page = await ui.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const attemptId of ["one", "two"])
    drivers.push(
      await launchDriver({
        scope: ["http://127.0.0.1/"],
        automationConsent: true,
        allowedActions: ["goto"],
        requireFor: ["read"],
        gate: {
          request: () =>
            new Promise((resolve) => {
              deny = resolve;
            }),
        },
        audit: () => {},
        recorder: new TraceRecorder({
          runId: "local-review",
          attemptId,
          targetId: "t",
          scenarioId: "s",
          surfaceId: "f",
          payloadId: "p",
        }),
        pacing: { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 },
      }),
    );
  const action = drivers[0].goto("http://127.0.0.1/").catch(() => undefined);
  await page.goto(service.url);
  await page.getByText("1 pending approvals", { exact: true }).waitFor();
  await page.locator("#summary.current, #summary .current").waitFor();
  assert.equal(await page.locator("#rows tr").count(), 2);
  assert.equal(await page.locator("details").count(), 3);
  await page.getByRole("button", { name: "Stop all browsers" }).click();
  await page.getByText("closed", { exact: true }).nth(1).waitFor();
  deny({ approved: false });
  await action;
  writeFileSync(join(dir, "change.json"), JSON.stringify({ nodeId: "trim", status: "ready" }));
  treeCommand(["update", "local-review", join(dir, "change.json"), "--db", db, "--revision", "1"]);
  await page.locator("#summary .stale").waitFor();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "JSON", exact: true }).click();
  assert.equal((await download).suggestedFilename(), "review.json");
  assert.deepEqual(errors, []);
  console.log("Monitor, stop acknowledgements and report refresh passed");
} finally {
  deny?.({ approved: false });
  await Promise.allSettled(drivers.map((d) => d.close()));
  await ui?.close();
  service?.server.close();
  rmSync(dir, { recursive: true, force: true });
}
