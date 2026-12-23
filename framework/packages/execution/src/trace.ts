import {
  DEFAULT_REDACTION_RULES,
  redact,
  type ActionRecord,
  type ConsoleRecord,
  type NetworkRecord,
  type RedactionRule,
  type SnapshotRecord,
  type Trace,
} from "@hydra/contracts";

export interface TraceIds {
  attemptId: string;
  runId: string;
  targetId: string;
  scenarioId: string;
  surfaceId: string;
  payloadId: string;
}

const now = (): string => new Date().toISOString();

/**
 * Collects everything observed during one attempt and emits a redacted Trace.
 * Redaction runs at capture time, so raw secrets never enter the in-memory trace.
 */
export class TraceRecorder {
  private readonly startedAt = now();
  private readonly startMs = Date.now();
  private readonly actions: ActionRecord[] = [];
  private readonly snapshots: SnapshotRecord[] = [];
  private readonly screenshots: string[] = [];
  private readonly network: NetworkRecord[] = [];
  private readonly console: ConsoleRecord[] = [];
  private finalOutput: string | undefined;
  private error: string | undefined;

  constructor(
    private readonly ids: TraceIds,
    private readonly rules: RedactionRule[] = DEFAULT_REDACTION_RULES,
  ) {}

  private clean(text: string | undefined): string | undefined {
    return text === undefined ? undefined : redact(text, this.rules);
  }

  recordAction(rec: Omit<ActionRecord, "ts"> & { ts?: string }): void {
    this.actions.push({
      ...rec,
      ts: rec.ts ?? now(),
      value: this.clean(rec.value),
      error: this.clean(rec.error),
    });
  }

  recordSnapshot(html: string, text: string): void {
    this.snapshots.push({ at: now(), html: redact(html, this.rules), text: redact(text, this.rules) });
  }

  addScreenshot(path: string): void {
    this.screenshots.push(path);
  }

  recordNetwork(method: string, url: string, status?: number): void {
    const rec: NetworkRecord = { ts: now(), method, url: redact(url, this.rules) };
    if (status !== undefined) rec.status = status;
    this.network.push(rec);
  }

  recordConsole(level: string, text: string): void {
    this.console.push({ ts: now(), level, text: redact(text, this.rules) });
  }

  setFinalOutput(text: string): void {
    this.finalOutput = redact(text, this.rules);
  }

  setError(message: string): void {
    this.error = redact(message, this.rules);
  }

  finalize(): Trace {
    const trace: Trace = {
      ...this.ids,
      startedAt: this.startedAt,
      durationMs: Date.now() - this.startMs,
      actions: this.actions,
      snapshots: this.snapshots,
      screenshots: this.screenshots,
      network: this.network,
      console: this.console,
      toolCalls: [],
    };
    if (this.finalOutput !== undefined) trace.finalOutput = this.finalOutput;
    if (this.error !== undefined) trace.error = this.error;
    return trace;
  }
}
