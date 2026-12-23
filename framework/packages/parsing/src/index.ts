import { createHash } from "node:crypto";
import { EvidenceSet, Pointer, PublicId, Trace, redact, type Observation } from "@hydra/contracts";

export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8");

/** A Playwright call log can contain typed text and the current value of a field. */
const dropCallLog = (text: string) => text.replace(/Call log:[\s\S]*/, "Call log: [REDACTED]");

export function sanitizeTrace(input: unknown): Trace {
  const trace = Trace.parse(input);
  PublicId.parse(trace.runId);
  PublicId.parse(trace.attemptId);
  trace.screenshots = [];
  delete trace.video;
  for (const action of trace.actions) {
    delete action.screenshot;
    if (action.type === "screenshot" || action.type === "type" || action.type === "upload") {
      action.value = "[REDACTED]";
      if (action.error) {
        // The runner copies the action error to the trace error.
        trace.error = trace.error?.replaceAll(action.error, "[REDACTED]");
        action.error = "[REDACTED]";
      }
    }
    if (action.error) action.error = dropCallLog(action.error);
  }
  if (trace.error) trace.error = dropCallLog(trace.error);
  for (const snapshot of trace.snapshots) snapshot.html = "[REDACTED]";
  for (const call of trace.toolCalls) {
    if (call.args !== undefined) call.args = "[REDACTED]";
    if (call.result !== undefined) call.result = "[REDACTED]";
  }
  const clean = JSON.stringify(trace, (_, v) => (typeof v === "string" ? redact(v) : v));
  return Trace.parse(JSON.parse(clean));
}

export function locations(trace: Trace): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const key of ["actions", "snapshots", "network", "console", "toolCalls"] as const) {
    trace[key].forEach((value, i) => fields.set(`/${key}/${i}`, value));
  }
  for (const key of ["finalOutput", "error"] as const) {
    if (trace[key] !== undefined) fields.set("/" + key, trace[key]);
  }
  return fields;
}

export function parseEvidence(
  input: unknown,
  nodeId: string,
  evidenceVersion: number,
  pointers?: string[],
) {
  const trace = sanitizeTrace(input);
  const { runId, attemptId } = trace;
  const bytes = encode(trace);
  const traceDigest = digest(bytes);
  const files = new Map<string, Buffer>([[traceDigest, bytes]]);
  const fields = locations(trace);
  const selected = [...new Set(pointers ?? fields.keys())].sort();
  const records = selected.map((pointer) => {
    Pointer.parse(pointer);
    if (!fields.has(pointer)) throw Error("Source pointer does not resolve");
    const sourceRef = { runId, attemptId, traceDigest, pointer };
    const artifact = encode(fields.get(pointer));
    const hash = digest(artifact);
    files.set(hash, artifact);
    const observation: Observation = {
      id: digest(encode(sourceRef)),
      sourceRef,
      kind: pointer.split("/")[1] as Observation["kind"],
      redacted: artifact.includes("[REDACTED]"),
    };
    const evidence = {
      id: digest(encode([observation.id, hash])),
      observationId: observation.id,
      digest: hash,
      byteLength: artifact.length,
      mediaType: "application/json",
    };
    return { observation, evidence };
  });
  const set = EvidenceSet.parse({
    runId,
    nodeId,
    attemptId,
    evidenceVersion,
    traceDigest,
    traceLength: bytes.length,
    records,
  });
  return { set, files };
}
