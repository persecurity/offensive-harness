import { parseArgs } from "node:util";
import { readFileSync, existsSync } from "node:fs";
import { parse } from "yaml";
import { TreeStore } from "@hydra/core";
import { AssessmentRequest, OpenRouterClient } from "@hydra/judge";
import { TestChange, Verdict } from "@hydra/contracts";

/** Keep the receipt of a paid call, even if other processes change the tree. */
function saveReceipt(store: TreeStore, runId: string, receipt: unknown) {
  for (let retry = 0; ; retry++) {
    const { revision } = store.load(runId);
    try {
      return store.recordReview(runId, revision, receipt);
    } catch (error) {
      if (retry === 9 || store.load(runId).revision === revision) throw error;
    }
  }
}

export async function reviewCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      revision: { type: "string" },
      catalog: { type: "string" },
      send: { type: "boolean" },
      verdict: { type: "string" },
    },
  });
  const [command, runId, arg] = positionals;
  if (
    !command ||
    !runId ||
    !arg ||
    positionals.length !== 3 ||
    !values.db ||
    !existsSync(values.db)
  )
    throw Error("Expected review command, run, leaf or file, and existing --db");
  const store = new TreeStore(values.db, { readOnly: command === "show" });
  try {
    if (command === "show") return store.review(runId, arg);
    const revision = Number(values.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) throw Error("Expected --revision");
    const read = (file: string) => parse(readFileSync(file, "utf8")) as unknown;
    const input = read(arg);
    if (command === "decide") {
      const decision = TestChange.parse(input);
      if (!decision.reviewer || !["passed", "failed", "inconclusive"].includes(decision.status))
        throw Error("Expected human decision");
      return store.update(runId, revision, decision);
    }
    if (command === "assess") {
      if (!values.send || !values.catalog)
        throw Error("Model evaluation requires --catalog and --send");
      const request = AssessmentRequest.parse(input);
      const view = store.review(runId, request.nodeId);
      if (
        view.revision !== revision ||
        view.quality.integrity !== "verified" ||
        !["running", "awaiting_review"].includes(view.leaf.status!) ||
        view.leaf.evidenceVersion !== request.evidenceVersion ||
        view.leaf.attemptId !== request.attemptId
      )
        throw Error("Expected current verified evidence");
      const client = new OpenRouterClient(
        read(values.catalog),
        process.env.OPENROUTER_API_KEY ?? "",
      );
      const assessment = await client.assess(
        request,
        view.observations.map((r) => ({ id: r.evidence.id, content: r.content })),
      );
      try {
        return store.recordReview(runId, revision, assessment);
      } catch (error) {
        const reason =
          store.load(runId).revision === revision
            ? `Assessment not saved: ${error instanceof Error ? error.message : String(error)}`
            : "Tree changed during assessment";
        const receipt = { ...assessment, kind: "usage", sourceRevision: revision, outcome: null };
        return { tree: saveReceipt(store, runId, receipt), assessmentDiscarded: true, reason };
      }
    }
    if (
      !["reopen", "retest", "notes", "automatic", "configure"].includes(command) ||
      !input ||
      typeof input !== "object"
    )
      throw Error("Invalid review command");
    if (command === "automatic") {
      if (!values.verdict) throw Error("Expected --verdict");
      const verdict = Verdict.parse(JSON.parse(readFileSync(values.verdict, "utf8")));
      if (
        verdict.mode !== "deterministic" ||
        verdict.automaticPassed === undefined ||
        !("attemptId" in input) ||
        input.attemptId !== verdict.attemptId
      )
        throw Error("Expected a matching automatic verdict");
      return store.recordReview(runId, revision, {
        ...input,
        kind: command,
        automaticPassed: verdict.automaticPassed,
        score: verdict.score,
      });
    }
    return store.recordReview(runId, revision, { ...input, kind: command });
  } finally {
    store.close();
  }
}
