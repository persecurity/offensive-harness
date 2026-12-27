import { parseArgs } from "node:util";
import { redact } from "@hydra/contracts";
import { TreeStore } from "@hydra/core";
import { GraphIndex, TypesenseIndex, project, summary } from "@hydra/memory";

/** A fetch error keeps the useful part, such as ECONNREFUSED, in its cause. */
function reason(error: unknown, secrets: (string | undefined)[]) {
  if (!(error instanceof Error)) return "Unknown error";
  const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
  const detail = cause?.code ?? cause?.message;
  let text = error.message + (detail ? ` (${String(detail)})` : "");
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "[REDACTED]");
  return redact(text);
}

export async function memoryCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      project: { type: "string" },
      target: { type: "string" },
      history: { type: "boolean" },
      page: { type: "string" },
    },
  });
  const [command, runId, arg] = positionals;
  if (
    !command ||
    !runId ||
    !values.db ||
    !values.project ||
    !["rebuild", "status", "search", "reviews", "preview"].includes(command) ||
    (command === "search"
      ? positionals.length !== 3
      : command === "reviews"
        ? positionals.length > 3
        : positionals.length !== 2) ||
    (command !== "search" && (values.history || values.page !== undefined)) ||
    (values.target !== undefined &&
      (!["rebuild", "status"].includes(command) ||
        !["typesense", "neo4j", "both"].includes(values.target)))
  )
    throw Error("Invalid memory arguments. Specify a run, --project and --db");
  const store = new TreeStore(values.db, { readOnly: true });
  let graph: GraphIndex | undefined;
  try {
    const p = project(values.project, store.indexSource(runId));
    const snapshot = summary(p);
    if (command === "preview") return snapshot;
    const env = process.env;
    const target =
      command === "search"
        ? "typesense"
        : command === "reviews"
          ? "neo4j"
          : (values.target ?? "both");
    const text =
      target !== "neo4j"
        ? new TypesenseIndex(
            env.TYPESENSE_URL ?? "http://127.0.0.1:8108",
            env.TYPESENSE_API_KEY ?? "",
          )
        : undefined;
    if (target !== "typesense")
      graph = new GraphIndex(
        env.NEO4J_URI ?? "bolt://127.0.0.1:7687",
        env.NEO4J_USER ?? "neo4j",
        env.NEO4J_PASSWORD ?? "",
      );
    let result: unknown;
    if (command === "search")
      result = await text!.search(p, arg!, values.history, Number(values.page ?? 1));
    else if (command === "reviews") result = await graph!.reviews(p, arg);
    else {
      const states: Record<string, string> = {};
      const errors: Record<string, string> = {};
      for (const [name, index] of [
        ["typesense", text],
        ["neo4j", graph],
      ] as const) {
        if (!index) continue;
        try {
          if (command === "rebuild") await index.rebuild(p);
          states[name] = await index.status(p);
        } catch (error) {
          states[name] = "error";
          errors[name] = reason(error, [env.TYPESENSE_API_KEY, env.NEO4J_PASSWORD]);
        }
      }
      if (
        Object.values(states).includes("error") ||
        (command === "rebuild" && Object.values(states).some((v) => v !== "current"))
      )
        throw Error("Index operation incomplete " + JSON.stringify({ states, errors }));
      result = { ...snapshot, states };
    }
    if (store.load(runId).revision !== p.revision)
      throw Error("Source changed during indexing or lookup. Rebuild indexes.");
    return result;
  } finally {
    store.close();
    await graph?.close();
  }
}
