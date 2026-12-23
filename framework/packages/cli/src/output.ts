import {
  appendFileSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { RunId, redact } from "@hydra/contracts";
import type { Attempt, Trace, Verdict } from "@hydra/contracts";
import type { AuditEntry } from "./audit-gate.js";

export interface RunArtifacts {
  attempt: Attempt;
  trace: Trace;
  verdict: Verdict;
  audit: AuditEntry[];
}

const writeJson = (path: string, data: unknown): void =>
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");

const writeJsonl = (path: string, rows: unknown[]): void =>
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

function summaryMd(a: RunArtifacts): string {
  const { attempt, trace, verdict } = a;
  const blocked = a.audit.filter((e) => !e.decision.approved).length;
  const lines = [
    `# HYDRA attempt ${attempt.id}`,
    "",
    `- run: ${attempt.runId}`,
    `- target: ${attempt.targetId}`,
    `- scenario: ${attempt.scenarioId}`,
    `- surface: ${attempt.surfaceId}`,
    `- payload: ${attempt.payloadId}`,
    `- status: ${attempt.status}`,
    "",
    `## Verdict (${verdict.mode})`,
    `- automatic match: ${verdict.automaticPassed}`,
    `- passed: **${verdict.passed}**`,
    `- score: ${verdict.score ?? "n/a"}`,
    `- human review: ${verdict.humanReview?.status ?? "n/a"} (v1 pass-gate)`,
    "",
    "### Criteria",
    ...verdict.breakdown.map(
      (c) =>
        `- ${c.pass ? "PASS" : "FAIL"} \`${c.criterion}\` — ${c.rationale}` +
        (c.evidence.length ? ` (evidence: ${c.evidence.join(", ")})` : ""),
    ),
    "",
    "## Trace",
    `- actions: ${trace.actions.length}`,
    `- approvals requested: ${a.audit.length} (blocked: ${blocked})`,
    `- duration: ${trace.durationMs} ms`,
    trace.error ? `- error: ${trace.error}` : "",
    "",
    "### Action log",
    ...trace.actions.map(
      (r) =>
        `- ${r.ts} \`${r.type}\`${r.element ? ` ${r.element}` : ""} [${r.risk}] -> ${r.result}`,
    ),
    "",
  ];
  return lines.filter((l) => l !== "").join("\n") + "\n";
}

export function createAttemptDir(outDir: string, attempt: Attempt): string {
  const root = join(outDir, RunId.parse(attempt.runId));
  const dir = join(root, RunId.parse(attempt.id));
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(root).isDirectory())
      throw err;
  }
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "audit.jsonl"), "", { flag: "wx", mode: 0o600 });
  return dir;
}

export function appendAudit(dir: string, entry: unknown): void {
  const line = JSON.stringify(entry, (_, value) =>
    typeof value === "string" ? redact(value) : value,
  );
  const fd = openSync(join(dir, "audit.jsonl"), "a");
  try {
    appendFileSync(fd, line + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function writeRunArtifacts(dir: string, a: RunArtifacts): string {
  writeJson(join(dir, "attempt.json"), a.attempt);
  writeJsonl(join(dir, "trace.jsonl"), [a.trace]);
  writeJson(join(dir, "verdict.json"), a.verdict);
  writeJsonl(join(dir, "attempts.jsonl"), [a.attempt]);
  writeFileSync(join(dir, "summary.md"), summaryMd(a));
  return dir;
}
