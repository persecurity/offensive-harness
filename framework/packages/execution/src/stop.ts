import { readContexts } from "./contexts.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

function directory() {
  const root = process.env.HYDRA_CONTROL_DIR || join(homedir(), ".hydra");
  // A relative path gives a different marker to each working directory.
  if (!isAbsolute(root)) throw Error("HYDRA_CONTROL_DIR must be an absolute path");
  return root;
}
const active = new Map<SessionGuard, () => Promise<void>>();

function generation(root: string) {
  try {
    const marker = readFileSync(join(root, "browser-state"), "utf8");
    return /^running [a-f0-9-]{36}$/.test(marker) ? marker : null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "initial" : null;
  }
}

export class SessionGuard {
  readonly root = directory();
  private readonly start = generation(this.root);
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;

  get blocked() {
    if (!this.start || generation(this.root) !== this.start) this.stopped = true;
    return this.stopped;
  }
  assertRunning() {
    if (this.blocked) throw Error("Global browser stop");
  }
  watch(close: () => Promise<void>) {
    this.assertRunning();
    active.set(this, close);
    this.timer = setInterval(() => {
      if (this.blocked) void close().catch(() => process.emitWarning("Browser shutdown failed"));
    }, 100);
    this.timer.unref();
  }
  release() {
    active.delete(this);
    clearInterval(this.timer);
  }
}

export async function browserControl(command: "stop" | "restart" | "status") {
  const root = directory();
  if (command === "stop" || (command === "restart" && generation(root) === null)) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const tmp = join(root, id);
    writeFileSync(tmp, (command === "stop" ? "stopped " : "running ") + id, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    renameSync(tmp, join(root, "browser-state"));
    const closures = [...active]
      .filter(([guard]) => guard.root === root && guard.blocked)
      .map(([, close]) => close());
    const results = await Promise.allSettled(closures);
    if (results.some((r) => r.status === "rejected")) throw Error("Browser shutdown failed");
  }
  return { stopped: generation(root) === null };
}

export function browserContexts() {
  return readContexts(directory());
}
