import { parseArgs } from "node:util";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { TreeStore, coverage } from "@hydra/core";

export function treeCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      revision: { type: "string" },
      after: { type: "string" },
    },
  });
  const [command, id, file] = positionals;
  if (
    !values.db ||
    !id ||
    !command ||
    !["init", "show", "update", "history", "resume"].includes(command) ||
    positionals.length !== (command === "update" ? 3 : 2) ||
    (command === "update") !== (values.revision !== undefined) ||
    (command !== "history" && values.after !== undefined)
  )
    throw Error("Invalid tree arguments. See hydra help.");
  if (command !== "init" && !existsSync(values.db)) throw Error("Tree database does not exist");
  const store = new TreeStore(values.db, { readOnly: command !== "init" && command !== "update" });
  const read = (name: string): unknown => parse(readFileSync(name, "utf8"));
  try {
    if (command === "history") return store.history(id, Number(values.after ?? 0));
    const tree =
      command === "init"
        ? store.create(read(id))
        : command === "update"
          ? store.update(id, Number(values.revision), read(file!))
          : command === "resume"
            ? store.resume(id)
            : store.load(id);
    return { tree, coverage: coverage(tree) };
  } finally {
    store.close();
  }
}
