import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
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
const RECORD = /^[a-f0-9-]{36}\.json$/;
const KEEP_FINISHED = 50;
/** A live driver updates its record each second, so an older file has no owner. */
const ABANDONED_MS = 60_000;

/** Keep the newest finished records and remove the others. */
function prune(dir: string) {
  const cutoff = Date.now() - ABANDONED_MS;
  const finished: { path: string; time: number }[] = [];
  for (const name of readdirSync(dir)) {
    if (!RECORD.test(name) && !name.endsWith(".tmp")) continue;
    const path = join(dir, name);
    const time = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (time === undefined || time > cutoff) continue;
    if (RECORD.test(name)) finished.push({ path, time });
    else rmSync(path, { force: true });
  }
  finished.sort((a, b) => b.time - a.time);
  for (const { path } of finished.slice(KEEP_FINISHED)) rmSync(path, { force: true });
}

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
    try {
      prune(dir);
    } catch {
      process.emitWarning("Cannot remove old context records");
    }
    this.timer = setInterval(() => this.refresh(), 1000);
    this.timer.unref();
  }
  private publish() {
    this.entry.updated = Date.now();
    // A unique name keeps one failed write from blocking the next one.
    const tmp = this.file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(tmp, JSON.stringify(this.entry), { mode: 0o600, flag: "wx" });
      renameSync(tmp, this.file);
    } finally {
      rmSync(tmp, { force: true });
    }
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
    // The cleanup after a browser crash must not hide the failure.
    if (this.entry.state === "failed" || this.entry.state === "closed") return;
    if (state !== "closing") clearInterval(this.timer);
    Object.assign(this.entry, { action: null, approvalPending: false, state });
    this.refresh();
  }
}

const ORDER = ["active", "closing", "unknown", "failed", "closed"];

/** Live contexts come first, then the most recent records. */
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
    .filter((n) => RECORD.test(n))
    .map((name) => {
      try {
        const row = Entry.parse(JSON.parse(readFileSync(join(dir, name), "utf8")));
        if (name !== row.id + ".json") throw Error();
        if (["active", "closing"].includes(row.state) && Math.abs(Date.now() - row.updated) > 5000)
          return { ...row, state: "unknown" as const, approvalPending: false, action: null };
        return row;
      } catch {
        return { id: name.slice(0, -5), state: "unknown" as const, updated: 0 };
      }
    })
    .sort(
      (a, b) =>
        ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
        // The heartbeat changes the time of live rows, so their order uses the ID.
        (a.state === "active" || a.state === "closing" ? 0 : b.updated - a.updated) ||
        a.id.localeCompare(b.id),
    );
}
