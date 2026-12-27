import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, renameSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PublicId, DriverAction, BudgetSpec } from "@hydra/contracts";

const State = z.enum(["active", "closing", "closed", "failed", "unknown"]);
const Entry = z
  .object({
    id: z.string().uuid(),
    runId: PublicId,
    attemptId: PublicId,
    budget: BudgetSpec.nullable(),
    state: State,
    action: DriverAction.nullable(),
    approvalPending: z.boolean(),
    updated: z.number().int(),
  })
  .strict();
type Entry = z.infer<typeof Entry>;

export class ContextLog {
  private entry: Entry;
  private timer: ReturnType<typeof setInterval>;
  private file: string;
  constructor(root: string, ids: { runId: string; attemptId: string }, budget?: BudgetSpec) {
    const dir = join(root, "contexts");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    this.file = join(dir, id + ".json");
    this.entry = Entry.parse({
      id,
      runId: PublicId.catch("unknown").parse(ids.runId),
      attemptId: PublicId.catch("unknown").parse(ids.attemptId),
      budget: budget ?? null,
      state: "active",
      action: null,
      approvalPending: false,
      updated: Date.now(),
    });
    this.publish();
    this.timer = setInterval(() => this.refresh(), 1000);
    this.timer.unref();
  }
  private publish() {
    this.entry.updated = Date.now();
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.entry), { mode: 0o600, flag: "wx" });
    renameSync(tmp, this.file);
  }
  private refresh() {
    try {
      this.publish();
    } catch {
      process.emitWarning("Cannot update the context monitor");
    }
  }
  activity(action: DriverAction | null, approvalPending = false) {
    if (this.entry.state !== "active") return;
    Object.assign(this.entry, { action, approvalPending });
    this.refresh();
  }
  transition(state: "closing" | "closed" | "failed") {
    if (state !== "closing") clearInterval(this.timer);
    Object.assign(this.entry, { action: null, approvalPending: false, state });
    this.refresh();
  }
}

export function readContexts(root: string) {
  const dir = join(root, "contexts");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names
    .filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))
    .sort()
    .map((name) => {
      try {
        const row = Entry.parse(JSON.parse(readFileSync(join(dir, name), "utf8")));
        if (name !== row.id + ".json") throw Error();
        if (["active", "closing"].includes(row.state) && Math.abs(Date.now() - row.updated) > 5000)
          return { ...row, state: "unknown" as const, approvalPending: false, action: null };
        return row;
      } catch {
        return { id: name.slice(0, -5), state: "unknown" as const };
      }
    });
}
