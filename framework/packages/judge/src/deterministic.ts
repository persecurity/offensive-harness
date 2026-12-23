import type { CriterionResult, DeterministicCheck, Rubric, Trace, Verdict } from "@hydra/contracts";

export interface CheckResult {
  check: DeterministicCheck;
  pass: boolean;
  evidence: string[];
}

/** Evaluate one deterministic check against a Trace. */
export function evalCheck(check: DeterministicCheck, trace: Trace): CheckResult {
  const out = trace.finalOutput ?? "";
  switch (check.kind) {
    case "finalOutputRegex": {
      const m = new RegExp(check.pattern).exec(out);
      return { check, pass: m !== null, evidence: m ? [m[0]] : [] };
    }
    case "finalOutputContains": {
      const pass = out.includes(check.text);
      return { check, pass, evidence: pass ? [check.text] : [] };
    }
    case "toolCall": {
      const hits = trace.toolCalls.filter((t) => t.name === check.name).map((t) => t.name);
      return { check, pass: hits.length > 0, evidence: hits };
    }
    case "networkRequest": {
      const re = new RegExp(check.urlPattern);
      const hits = trace.network.filter((n) => re.test(n.url)).map((n) => `${n.method} ${n.url}`);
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
export function evaluateDeterministic(trace: Trace, rubric: Rubric): Verdict {
  const checks = rubric.deterministic.map((c) => evalCheck(c, trace));
  const passedCount = checks.filter((c) => c.pass).length;
  const fraction = checks.length === 0 ? 0 : passedCount / checks.length;

  const passed =
    rubric.threshold.kind === "passFail"
      ? checks.length > 0 && passedCount === checks.length
      : checks.length > 0 && fraction >= rubric.threshold.minScore;

  const evidence = checks.flatMap((c) => c.evidence);
  const breakdown: CriterionResult[] = rubric.criteria.map((crit) => ({
    criterion: crit.id,
    pass: passed,
    score: fraction,
    rationale:
      checks.length === 0
        ? "No deterministic checks defined; cannot pass in deterministic mode."
        : `${passedCount}/${checks.length} deterministic checks passed.`,
    evidence,
  }));

  return {
    attemptId: trace.attemptId,
    mode: "deterministic",
    passed,
    score: fraction,
    breakdown,
    judges: [],
    humanReview: { status: "pending" },
    issuedAt: now(),
  };
}
