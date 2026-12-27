import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { TreeStore } from "@hydra/core";

function readJSON(file: string): unknown {
  const content = readFileSync(file, "utf8");
  try {
    return JSON.parse(content);
  } catch {
    throw Error("Expected one JSON record");
  }
}

export function evidenceCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      revision: { type: "string" },
      pointer: { type: "string", multiple: true },
      graceHours: { type: "string" },
    },
  });
  const [command, id = "", leaf = "", trace = ""] = positionals;
  const sizes = new Map([
    ["import", 4],
    ["list", 2],
    ["read", 3],
    ["verify", 2],
    ["export", 3],
    ["restore", 2],
    ["cleanup", 1],
  ]);
  if (
    !command ||
    sizes.get(command) !== positionals.length ||
    !values.db ||
    (command === "import") !== (values.revision !== undefined) ||
    (command !== "import" && values.pointer) ||
    (command !== "cleanup" && values.graceHours !== undefined)
  )
    throw Error("Invalid evidence arguments");
  if (command !== "restore" && !existsSync(values.db)) throw Error("Tree database does not exist");
  const store = new TreeStore(values.db, {
    readOnly: ["list", "read", "verify", "export"].includes(command),
  });
  try {
    switch (command) {
      case "import":
        return store.importEvidence(
          id,
          leaf,
          Number(values.revision),
          readJSON(trace),
          values.pointer,
        );
      case "read":
        return store.readEvidence(id, leaf);
      case "list":
        return store.evidence(id);
      case "verify":
        return store.verifyEvidence(id);
      case "export": {
        const archive = store.exportEvidence(id);
        writeFileSync(leaf, JSON.stringify(archive) + "\n", { flag: "wx", mode: 0o600 });
        return { runId: id, revision: archive.revision };
      }
      case "restore":
        return store.restoreEvidence(readJSON(id));
      case "cleanup":
        return {
          removed: store.cleanupEvidence(Math.round(Number(values.graceHours ?? 24) * 3600000)),
        };
    }
  } finally {
    store.close();
  }
}
