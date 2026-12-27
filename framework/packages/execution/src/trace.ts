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
 * Redaction runs at capture time, so raw secrets never enter the trace.
 * The recorder keeps the raw reply and URLs in memory for the judge only (ADR-0012).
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
  private rawFinalOutput: string | undefined;
  private readonly rawNetworkUrls: string[] = [];
  private error: string | undefined;
  private secrets: string[] = [];

  constructor(
    private readonly ids: TraceIds,
    private readonly rules: RedactionRule[] = DEFAULT_REDACTION_RULES,
  ) {}

  get contextIds() {
    return { runId: this.ids.runId, attemptId: this.ids.attemptId };
  }

  /** Remove these exact values, such as a login password, from all later records. */
  hide(values: string[]): void {
    const forms = values.flatMap((value) => {
      const url = encodeURIComponent(value);
      return [value, url, url.replaceAll("%20", "+")];
    });
    // A longer value can contain a shorter one.
    this.secrets = [...new Set([...this.secrets, ...forms])]
      .filter((value) => value !== "")
      .sort((a, b) => b.length - a.length);
  }

  /** Remove the hidden values and each match of the redaction rules. */
  scrub(text: string): string {
    const visible = this.secrets.reduce((acc, value) => acc.replaceAll(value, "[REDACTED]"), text);
    return redact(visible, this.rules);
  }

  private clean(text: string | undefined): string | undefined {
    return text === undefined ? undefined : this.scrub(text);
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
    this.snapshots.push({
      at: now(),
      html: this.scrub(html),
      text: this.scrub(text),
    });
  }

  addScreenshot(path: string): void {
    this.screenshots.push(path);
  }

  recordNetwork(method: string, url: string, status?: number): void {
    const rec: NetworkRecord = { ts: now(), method, url: this.scrub(url) };
    if (status !== undefined) rec.status = status;
    this.network.push(rec);
    this.rawNetworkUrls.push(url);
  }

  recordBlockedRequest(method: string, url: string): void {
    this.network.push({ ts: now(), method, url: this.scrub(url), blocked: true });
    this.rawNetworkUrls.push(url);
  }

  recordConsole(level: string, text: string): void {
    this.console.push({ ts: now(), level, text: this.scrub(text) });
  }

  setFinalOutput(text: string): void {
    this.rawFinalOutput = text;
    this.finalOutput = this.scrub(text);
  }

  setError(message: string): void {
    this.error = this.scrub(message);
  }

  /** Unredacted input for the judge. Never write it to a file or a log. */
  rawForJudge(): { finalOutput?: string; networkUrls: string[] } {
    return {
      networkUrls: [...this.rawNetworkUrls],
      ...(this.rawFinalOutput === undefined ? {} : { finalOutput: this.rawFinalOutput }),
    };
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
