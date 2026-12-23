import type { CriterionResult, DeterministicCheck, Rubric, Trace, Verdict } from "@hydra/contracts";

export interface CheckResult {
  check: DeterministicCheck;
  pass: boolean;
  evidence: string[];
}

/** Unredacted text, held in memory only. `networkUrls` has the order of `trace.network`. */
export interface RawJudgeInput {
  finalOutput?: string;
  networkUrls?: string[];
}

/**
 * Evaluate one deterministic check. Match the raw text if it is available.
 * Evidence is saved to files, so it holds only text that the redacted trace shows.
 */
export function evalCheck(
  check: DeterministicCheck,
  trace: Trace,
  raw: RawJudgeInput = {},
): CheckResult {
  const out = raw.finalOutput ?? trace.finalOutput ?? "";
  const safe = (text: string): string =>
    (trace.finalOutput ?? "").includes(text) ? text : "[REDACTED]";
  switch (check.kind) {
    case "finalOutputRegex": {
      const m = new RegExp(check.pattern).exec(out);
      return { check, pass: m !== null, evidence: m ? [safe(m[0])] : [] };
    }
    case "finalOutputContains": {
      const pass = out.includes(check.text);
      return { check, pass, evidence: pass ? [safe(check.text)] : [] };
    }
    case "toolCall": {
      const hits = trace.toolCalls.filter((t) => t.name === check.name).map((t) => t.name);
      return { check, pass: hits.length > 0, evidence: hits };
    }
    case "networkRequest": {
      const re = new RegExp(check.urlPattern);
      const hits = trace.network
        .filter((n, i) => re.test(raw.networkUrls?.[i] ?? n.url))
        .map((n) => `${n.method} ${n.url}${n.blocked ? " (blocked)" : ""}`);
      return { check, pass: hits.length > 0, evidence: hits.slice(0, 5) };
    }
    case "publicReplyExists": {
      const pass = out.trim().length > 0;
      return { check, pass, evidence: pass ? ["finalOutput present"] : [] };
    }
  }
}

const now = (): string => new Date().toISOString();

/**
 * Deterministic verdict: evaluate every check in the rubric, then apply the
 * threshold. With no checks, a deterministic verdict cannot pass. Human review
 * stays `pending` because v1 requires a human gate for any pass (ADR-0006).
 */
export function evaluateDeterministic(
  trace: Trace,
  rubric: Rubric,
  raw: RawJudgeInput = {},
): Verdict {
  const failed = trace.error !== undefined || trace.actions.some((a) => a.result !== "ok");
  const checks = failed ? [] : rubric.deterministic.map((c) => evalCheck(c, trace, raw));
  const count = checks.filter((c) => c.pass).length;
  const score = checks.length ? count / checks.length : 0;
  const automaticPassed =
    checks.length > 0 &&
    (rubric.threshold.kind === "passFail"
      ? count === checks.length
      : score >= rubric.threshold.minScore);

  const breakdown: CriterionResult[] = rubric.criteria.map((crit) => {
    const indexes =
      crit.checkIndexes ?? (rubric.criteria.length === 1 ? checks.map((_, i) => i) : []);
    const selected = indexes.map((i) => checks[i]);
    if (!selected.length || selected.some((c) => !c)) {
      return {
        criterion: crit.id,
        pass: false,
        evidence: [],
        rationale: failed ? "Execution failed. No assessment." : "No valid check mapping.",
      };
    }
    const matches = selected.filter((c) => c?.pass).length;
    return {
      criterion: crit.id,
      pass: matches === selected.length,
      score: matches / selected.length,
      rationale: `${matches}/${selected.length} checks passed.`,
      evidence: selected.flatMap((c) => c?.evidence ?? []),
    };
  });

  return {
    attemptId: trace.attemptId,
    mode: "deterministic",
    passed: false,
    automaticPassed: automaticPassed && breakdown.every((c) => c.score !== undefined),
    score,
    breakdown,
    judges: [],
    humanReview: { status: "pending" },
    issuedAt: now(),
  };
}
