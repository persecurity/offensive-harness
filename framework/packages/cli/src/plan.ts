import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { analyze, propose, inspect } from "@hydra/planning";

export async function planCommand(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { db: { type: "string" } },
  });
  const [command, file] = positionals;
  if (
    !command ||
    !file ||
    positionals.length !== 2 ||
    !["check", "propose", "inspect", "import"].includes(command) ||
    (command === "import" ? !values.db : values.db !== undefined)
  )
    throw Error("Invalid plan arguments. See hydra help.");
  const input: unknown = parse(readFileSync(file, "utf8"), {
    maxAliasCount: 0,
    prettyErrors: false,
  });
  if (command === "check") return analyze(input);
  if (command === "propose") return propose(input);
  const result = inspect(input);
  if (command === "inspect") return result;
  const { TreeStore } = await import("@hydra/core");
  const store = new TreeStore(values.db!);
  try {
    return store.create(result.proposal.plan);
  } finally {
    store.close();
  }
}
