import process from "node:process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import console from "node:console";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { once } from "node:events";
import { DenyAllGate, TraceRecorder, launchDriver } from "../dist/index.js";

const requests = [];
const audit = [];
const server = createServer((request, response) => {
  requests.push(request.url);
  if (request.url === "/allowed/redirect") {
    response.writeHead(302, { location: "/outside" }).end();
  } else if (request.url === "/allowed/start") {
    response.writeHead(302, { location: "/allowed/form" }).end();
  } else {
    response
      .writeHead(200, { "content-type": "text/html" })
      .end('<link rel="icon" href="data:,"><p>Local test</p><input>');
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const dir = mkdtempSync(join(tmpdir(), "scope-test-"));
process.env.HYDRA_CONTROL_DIR = dir;
const base = `http://127.0.0.1:${server.address().port}/allowed/`;
try {
  const driver = await launchDriver({
    scope: [base],
    automationConsent: true,
    allowedActions: ["goto", "type", "click", "screenshot"],
    requireFor: [],
    audit: (reason) => audit.push(reason),
    gate: new DenyAllGate(),
    pacing: { mode: "aggressive", minDelayMs: 0, maxDelayMs: 0, readingPauseMs: 0 },
    recorder: new TraceRecorder({
      attemptId: "a",
      runId: "r",
      targetId: "t",
      scenarioId: "s",
      surfaceId: "f",
      payloadId: "p",
    }),
  });
  try {
    await driver.goto(base);
    assert.equal(driver.url(), base);
    await driver.goto(base + "start");
    driver.useProfile({ elements: { field: { by: "css", value: "input" } } });
    await driver.type("field", "test");
    await assert.rejects(driver.click("field"), /Approval denied/);
    const shot = join(dir, "test.png");
    await driver.screenshot(shot);
    assert.equal(readFileSync(shot).subarray(1, 4).toString(), "PNG");
    await assert.rejects(driver.goto(base + "redirect"));
  } finally {
    await driver
      .close()
      .catch((error) => assert.match(error.message, /Redirect disabled|Navigation outside scope/));
  }
  assert.ok(audit.includes("Redirect disabled"));
  assert.deepEqual(requests, ["/allowed/", "/allowed/start", "/allowed/form", "/allowed/redirect"]);
  console.log("Local scope test passed", requests, audit);
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
