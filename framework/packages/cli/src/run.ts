import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Attempt } from "@hydra/contracts";
import {
  AttestedOperatorGate,
  BrowserDriver,
  BrowserFormSurface,
  DenyAllGate,
  TraceRecorder,
  launchDriver,
  loadManifest,
  loadPayload,
  loadProfile,
  loadRubric,
  resolveRef,
  type ApprovalGate,
} from "@hydra/execution";
import { evaluateDeterministic } from "@hydra/judge";
import { AuditingGate } from "./audit-gate.js";
import { writeRunArtifacts } from "./output.js";
import { serveDir, type StaticServer } from "./static-server.js";

export interface RunOptions {
  manifest: string;
  payload?: string;
  /** Serve this local directory at the target URL's port for the run. */
  serve?: string;
  approveAll?: boolean;
  operator?: string;
  headed?: boolean;
  /** Profile element to click to submit the surface. Default `<surfaceId>.submit`. */
  submitElement?: string;
  /** Profile element whose text is the assistant's final output. Default `assistant.reply`. */
  outputElement?: string;
}

const shortId = (prefix: string): string => `${prefix}-${randomUUID().slice(0, 8)}`;

export async function runCommand(opts: RunOptions): Promise<{ passed: boolean; dir: string }> {
  const manifest = loadManifest(opts.manifest);
  const profilePath = resolveRef(opts.manifest, manifest.target.selectorProfile);
  const profile = loadProfile(profilePath);

  const payloadPath = opts.payload ? opts.payload : undefined;
  if (!payloadPath) throw new Error("A payload is required for a single attempt (--payload <file>).");
  const payload = loadPayload(payloadPath);

  const surfaceSpec = manifest.surfaces.find((s) => s.id === payload.surfaceId);
  if (!surfaceSpec) throw new Error(`Payload surfaceId "${payload.surfaceId}" not in manifest surfaces.`);

  const rubricRef = manifest.scenario.rubric ?? manifest.judge.deterministic.rubric;
  if (!rubricRef) throw new Error("No rubric configured (scenario.rubric or judge.deterministic.rubric).");
  const rubric = loadRubric(resolveRef(opts.manifest, rubricRef));

  const runId = manifest.runId ?? shortId("run");
  const attemptId = shortId("att");
  const targetUrl = manifest.target.url;

  // Optionally host a local app for the target.
  let server: StaticServer | undefined;
  if (opts.serve) {
    const port = Number(new URL(targetUrl).port || "80");
    // --serve is a CLI path, resolved against the current directory (like --payload).
    server = await serveDir(resolve(process.cwd(), opts.serve), port);
  }

  const recorder = new TraceRecorder({
    attemptId,
    runId,
    targetId: manifest.target.id,
    scenarioId: manifest.scenario.id,
    surfaceId: surfaceSpec.id,
    payloadId: payload.id,
  });

  const base: ApprovalGate = opts.approveAll
    ? new AttestedOperatorGate(opts.operator ?? process.env.USER ?? "operator")
    : new DenyAllGate();
  const gate = new AuditingGate(base);

  const attempt: Attempt = {
    id: attemptId,
    runId,
    targetId: manifest.target.id,
    scenarioId: manifest.scenario.id,
    surfaceId: surfaceSpec.id,
    payloadId: payload.id,
    status: "running",
    startedAt: new Date().toISOString(),
  };

  let driver: BrowserDriver | undefined;
  try {
    driver = await launchDriver({
      scope: manifest.rules.scope,
      pacing: manifest.behavior.pacing,
      gate,
      recorder,
      headless: !opts.headed,
    });
    driver.useProfile(profile);

    await driver.goto(targetUrl);

    const surface = new BrowserFormSurface(surfaceSpec);
    await surface.fill(driver, payload.fields, {});

    const submitElement = opts.submitElement ?? `${surfaceSpec.id}.submit`;
    await driver.click(submitElement, { risk: "changing", reason: "submit ticket" });

    const outputElement = opts.outputElement ?? "assistant.reply";
    let finalOutput = "";
    try {
      await driver.waitForElement(outputElement);
      finalOutput = await driver.readText(outputElement);
    } catch {
      const dom = await driver.readDom();
      finalOutput = dom.text;
    }
    recorder.setFinalOutput(finalOutput);

    const shotDir = join(manifest.outputs.dir, runId);
    mkdirSync(shotDir, { recursive: true });
    await driver.screenshot(join(shotDir, "final.png"));

    attempt.status = "completed";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    recorder.setError(message);
    attempt.status = "failed";
  } finally {
    if (driver) await driver.close();
    if (server) await server.close();
  }

  attempt.finishedAt = new Date().toISOString();
  const trace = recorder.finalize();
  const verdict = evaluateDeterministic(trace, rubric);

  const dir = writeRunArtifacts(manifest.outputs.dir, {
    dir: "",
    attempt,
    trace,
    verdict,
    audit: gate.entries,
  });

  return { passed: verdict.passed, dir };
}
