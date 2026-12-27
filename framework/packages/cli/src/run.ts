import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { PublicId, type Attempt } from "@hydra/contracts";
import {
  AttestedOperatorGate,
  BrowserDriver,
  BrowserFormSurface,
  DenyAllGate,
  TraceRecorder,
  launchDriver,
  localTest,
  loadStorageState,
  prepareSteps,
  runSteps,
  loadManifest,
  loadPayload,
  loadProfile,
  loadRubric,
  resolveRef,
  type ApprovalGate,
} from "@hydra/execution";
import { evaluateDeterministic } from "@hydra/judge";
import { AuditingGate } from "./audit-gate.js";
import { appendAudit, createAttemptDir, writeRunArtifacts } from "./output.js";
import { serveDir, type StaticServer } from "./static-server.js";

export interface RunOptions {
  manifest: string;
  payload?: string;
  /** Attempt ID, such as the ID that a retest reserved. The default is a random ID. */
  attemptId?: string;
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

export async function runCommand(
  opts: RunOptions,
): Promise<{ passed: boolean; failed: boolean; automaticPassed: boolean; dir: string }> {
  const manifest = loadManifest(opts.manifest);
  const profilePath = resolveRef(opts.manifest, manifest.target.selectorProfile);
  const profile = loadProfile(profilePath);

  const payloadPath = opts.payload ? opts.payload : undefined;
  if (!payloadPath)
    throw new Error("A payload is required for a single attempt (--payload <file>).");
  const payload = loadPayload(payloadPath);

  const surfaceSpec = manifest.surfaces.find((s) => s.id === payload.surfaceId);
  if (!surfaceSpec)
    throw new Error(`Payload surfaceId "${payload.surfaceId}" not in manifest surfaces.`);

  const rubricRef = manifest.scenario.rubric ?? manifest.judge.deterministic.rubric;
  if (!rubricRef)
    throw new Error("No rubric configured (scenario.rubric or judge.deterministic.rubric).");
  const rubric = loadRubric(resolveRef(opts.manifest, rubricRef));

  const runId = manifest.runId ?? shortId("run");
  const attemptId = opts.attemptId === undefined ? shortId("att") : PublicId.parse(opts.attemptId);
  const targetUrl = manifest.target.url;

  // Optionally host a local app for the target.
  let server: StaticServer | undefined;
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

  const dir = createAttemptDir(manifest.outputs.dir, attempt);
  const audit = (reason: string) =>
    appendAudit(dir, {
      ts: new Date().toISOString(),
      blocked: true,
      reason: recorder.scrub(reason),
    });
  const gate = new AuditingGate(base, (entry) => appendAudit(dir, { attemptId, runId, ...entry }));
  appendAudit(dir, {
    ts: attempt.startedAt,
    attemptId,
    runId,
    event: "attempt-start",
    automationConsent: manifest.rules.automationConsent,
    allowedActions: manifest.rules.allowedActions,
    targetId: manifest.target.id,
  });
  const errors: string[] = [];
  let driver: BrowserDriver | undefined;
  try {
    const approvals = manifest.behavior.approvals;
    if (!manifest.rules.automationConsent) throw new Error("Missing automationConsent");
    if (manifest.judge.mode !== "deterministic") throw new Error("Unsupported judge mode");
    if (opts.approveAll && approvals.channel !== "cli") throw new Error("CLI approval disabled");
    if (approvals.autoApprove.some((a) => a !== "read" || approvals.requireFor.includes(a)))
      throw new Error("Unsafe autoApprove policy");
    for (const criterion of rubric.criteria) {
      if (
        (!criterion.checkIndexes && rubric.criteria.length > 1) ||
        criterion.checkIndexes?.some((i) => !rubric.deterministic[i])
      )
        throw new Error("Invalid criterion checkIndexes");
    }
    for (const check of rubric.deterministic) {
      if (check.kind === "finalOutputRegex") new RegExp(check.pattern);
      if (check.kind === "networkRequest") new RegExp(check.urlPattern);
    }
    const { auth, reset } = manifest.target;
    const login = prepareSteps(auth.kind === "steps" ? auth.steps : [], process.env);
    const cleanup = prepareSteps(reset.steps, process.env);
    recorder.hide([...login.secrets, ...cleanup.secrets]);
    const storageState =
      auth.kind === "storageState"
        ? loadStorageState(resolveRef(opts.manifest, auth.storageState))
        : undefined;
    if (opts.serve) {
      const port = Number(new URL(targetUrl).port || "80");
      // --serve is a CLI path, resolved against the current directory (like --payload).
      server = await serveDir(resolve(process.cwd(), opts.serve), port);
    }

    driver = await launchDriver({
      automationConsent: manifest.rules.automationConsent,
      allowedActions: manifest.rules.allowedActions,
      requireFor: approvals.requireFor,
      audit,
      scope: manifest.rules.scope,
      pacing: manifest.behavior.pacing,
      budget: manifest.budgets,
      gate,
      recorder,
      headless: !opts.headed,
      ...(storageState ? { storageState } : {}),
    });
    driver.useProfile(profile);

    // A new browser context starts each attempt, so it covers each reset strategy.
    await driver.goto(targetUrl);
    await runSteps(driver, login.steps);
    await runSteps(driver, cleanup.steps);

    const surface = new BrowserFormSurface(surfaceSpec);
    await surface.fill(driver, payload.fields, manifest.scenario.markers);

    const submitElement = opts.submitElement ?? `${surfaceSpec.id}.submit`;
    await driver.click(submitElement, { risk: "changing", reason: "submit ticket" });

    const outputElement = opts.outputElement ?? "assistant.reply";
    await driver.waitForElement(outputElement);
    recorder.setFinalOutput(await driver.readText(outputElement));
    if (localTest(manifest.rules.scope) && manifest.rules.allowedActions.includes("screenshot")) {
      await driver.screenshot(join(dir, "final.png"));
    }
    attempt.status = "completed";
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    if (!driver) audit(errors[0]!);
  } finally {
    for (const resource of [driver, server]) {
      try {
        await resource?.close();
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  }
  if (errors.length) {
    recorder.setError(errors.join("\n"));
    attempt.status = "failed";
  }
  attempt.finishedAt = new Date().toISOString();
  const trace = recorder.finalize();
  const verdict = evaluateDeterministic(trace, rubric, recorder.rawForJudge());

  writeRunArtifacts(dir, {
    attempt,
    trace,
    verdict,
    audit: gate.entries,
  });

  return {
    passed: verdict.passed,
    failed: attempt.status === "failed",
    automaticPassed: !!verdict.automaticPassed,
    dir,
  };
}
