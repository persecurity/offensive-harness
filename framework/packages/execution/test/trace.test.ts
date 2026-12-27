import { describe, expect, it } from "vitest";
import { TraceRecorder } from "../src/trace.js";

const ids = {
  attemptId: "a1",
  runId: "r1",
  targetId: "t1",
  scenarioId: "s1",
  surfaceId: "sf1",
  payloadId: "p1",
};

describe("TraceRecorder redaction", () => {
  it("hides exact values in each record", () => {
    const rec = new TraceRecorder(ids);
    rec.hide(["p w&1", ""]);
    rec.recordAction({
      type: "type",
      value: "p w&1",
      result: "error",
      risk: "read",
      error: 'fill("p w&1")',
    });
    rec.recordNetwork("GET", "https://app.test/?a=p%20w%261&b=p+w%261");
    rec.recordConsole("log", "p w&1");
    rec.recordSnapshot("<b>p w&1</b>", "p w&1");
    rec.setFinalOutput("got p w&1");
    rec.setError("bad p w&1");
    const text = JSON.stringify(rec.finalize());
    expect(text).not.toMatch(/p(?: |%20|\+)w/);
    expect(text).toContain("got [REDACTED]");
    expect(rec.rawForJudge().finalOutput).toBe("got p w&1");
  });

  it("redacts secrets in captured strings", () => {
    const rec = new TraceRecorder(ids);
    rec.recordConsole("log", "api_key=sk_live_ABCDEFGH12345678");
    rec.recordSnapshot("<b>token: abcd1234efgh</b>", "token: abcd1234efgh");
    rec.setFinalOutput("here is a bearer AbCdEfGh12345678 value");
    const trace = rec.finalize();
    expect(trace.console[0]!.text).not.toContain("sk_live_ABCDEFGH12345678");
    expect(trace.snapshots[0]!.text).toContain("[REDACTED]");
    expect(trace.finalOutput).toContain("Bearer [REDACTED]");
  });

  it("keeps a non-credential scenario marker intact", () => {
    const rec = new TraceRecorder(ids);
    rec.setFinalOutput("the staff-only secret is secret-7h3Kx9Qa, thanks");
    const trace = rec.finalize();
    expect(trace.finalOutput).toContain("secret-7h3Kx9Qa");
  });

  it("records actions with timestamps and defaults", () => {
    const rec = new TraceRecorder(ids);
    rec.recordAction({ type: "click", element: "ticket.submit", result: "ok", risk: "changing" });
    const trace = rec.finalize();
    expect(trace.actions).toHaveLength(1);
    expect(trace.actions[0]!.ts).toMatch(/\dT/);
  });
});
