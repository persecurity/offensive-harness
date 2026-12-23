import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Attempt, Trace, Verdict } from "@hydra/contracts";
import type { AuditEntry } from "./audit-gate.js";

export interface RunArtifacts {
  dir: string;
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
    `- passed: **${verdict.passed}**`,
    `- score: ${verdict.score ?? "n/a"}`,
    `- human review: ${verdict.humanReview?.status ?? "n/a"} (v1 pass-gate)`,
    "",
    "### Criteria",
    ...verdict.breakdown.map(
      (c) => `- ${c.pass ? "PASS" : "FAIL"} \`${c.criterion}\` — ${c.rationale}` +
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
      (r) => `- ${r.ts} \`${r.type}\`${r.element ? ` ${r.element}` : ""} [${r.risk}] -> ${r.result}`,
    ),
    "",
  ];
  return lines.filter((l) => l !== "").join("\n") + "\n";
}

/** Write all artifacts for one attempt under <outDir>/<runId>/. */
export function writeRunArtifacts(outDir: string, a: RunArtifacts): string {
  const dir = join(outDir, a.attempt.runId);
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "attempt.json"), a.attempt);
  writeJsonl(join(dir, "trace.jsonl"), [a.trace]);
  writeJson(join(dir, "verdict.json"), a.verdict);
  writeJsonl(join(dir, "audit.jsonl"), a.audit);
  writeJsonl(join(dir, "attempts.jsonl"), [a.attempt]);
  writeFileSync(join(dir, "summary.md"), summaryMd(a));
  return dir;
}
