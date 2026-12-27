import { parseArgs, isDeepStrictEqual } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
import { ReviewReport } from "@hydra/contracts";
import { TreeStore } from "@hydra/core";

export function capture(db: string, runId: string) {
  const store = new TreeStore(db, { readOnly: true });
  try {
    return ReviewReport.parse(JSON.parse(JSON.stringify(store.report(runId))));
  } finally {
    store.close();
  }
}
export function readReport(file: string) {
  return ReviewReport.parse(JSON.parse(readFileSync(file, "utf8")));
}
export function compare(db: string, report: ReviewReport) {
  const unknown = {
    status: "unknown",
    changed: [] as string[],
    report,
    decisionStates: report.leaves.flatMap((l) =>
      l.decisions.map((d) => ({ nodeId: l.nodeId, decisionId: d.id, state: "unknown" })),
    ),
  };
  try {
    const live = capture(db, report.runId);
    const old = new Map(report.leaves.map((l) => [l.nodeId, l]));
    const now = new Map(live.leaves.map((l) => [l.nodeId, l]));
    const ids = new Set([...old.keys(), ...now.keys()]);
    const changed = [...ids].filter((id) => !isDeepStrictEqual(old.get(id), now.get(id)));
    // A legacy leaf can have evidence without an attempt ID.
    const invalid = live.leaves.some(
      (l) => l.quality.issues.length > 0 || (l.attemptId && l.quality.integrity !== "verified"),
    );
    const stale =
      live.revision !== report.revision ||
      changed.length > 0 ||
      !isDeepStrictEqual(live.usage, report.usage);
    const decisionStates = report.leaves.flatMap((leaf) => {
      const current = now.get(leaf.nodeId);
      return leaf.decisions.map((d) => {
        const match = current?.decisions.find((item) => item.id === d.id);
        const state =
          !match || !current
            ? "unknown"
            : match.stale
              ? "stale"
              : current.quality.integrity !== "verified"
                ? "unknown"
                : current.currentDecision === d.id
                  ? "current"
                  : "historical";
        return { nodeId: leaf.nodeId, decisionId: d.id, state };
      });
    });
    return {
      status: invalid ? "unknown" : stale ? "stale" : "current",
      changed,
      report,
      decisionStates,
    };
  } catch {
    return unknown;
  }
}
export type Checked = ReturnType<typeof compare>;
export const formats = ["json", "md", "html"] as const;
export type Format = (typeof formats)[number];
const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export function render(view: Checked, format: Format) {
  if (format === "json") return JSON.stringify(view, null, 2) + "\n";
  const { report: r, status, changed } = view;
  const title = "Review · " + r.runId + " · revision " + r.revision + " · " + status;
  const sections = [
    [
      "Run usage",
      ["Changed leaves: " + (changed.join(", ") || "—"), JSON.stringify(r.usage)],
    ] as const,
    ...r.leaves.map(
      (l) =>
        [
          l.nodeId + " · " + l.status,
          [
            l.requirement,
            "Target " + (l.targetId ?? "—") + " · scenario " + (l.scenarioId ?? "—"),
            "Attempt " +
              (l.attemptId ?? "—") +
              " · version " +
              (l.evidenceVersion ?? "—") +
              " · reserved " +
              (l.reservedAttemptId ?? "—"),
            "Quality " +
              l.quality.integrity +
              " · " +
              l.quality.verification +
              " · count " +
              (l.quality.evidenceCount ?? "unknown"),
            "Issues: " + JSON.stringify(l.quality.issues),
            "Counterevidence: " + (l.quality.counterevidence.join(", ") || "—"),
            "Limitations: " + (l.quality.limitations.join(" | ") || "—"),
            "Decision at capture: " + (l.currentDecision ?? "—"),
            ...l.decisions.map((d) =>
              [
                d.ts,
                d.id,
                "revision",
                d.revision,
                d.outcome,
                d.attemptId ?? "—",
                "version",
                d.evidenceVersion ?? "—",
                "now",
                view.decisionStates.find((s) => s.nodeId === l.nodeId && s.decisionId === d.id)
                  ?.state,
              ].join(" "),
            ),
            ...l.history.map(
              (h) =>
                "Attempt " +
                h.attemptId +
                " · version " +
                h.evidenceVersion +
                " · evidence " +
                h.evidenceIds.join(", "),
            ),
            ...l.evidence.map(
              (e) =>
                "Evidence " +
                e.id +
                " · observation " +
                e.observationId +
                " · " +
                e.traceDigest +
                "#" +
                e.pointer,
            ),
          ],
        ] as const,
    ),
  ];
  if (format === "md")
    return (
      "# " +
      title +
      "\n" +
      sections
        .map(
          ([heading, lines]) =>
            "\n## " +
            heading +
            "\n\n" +
            lines
              .join("\n")
              .split(/\r\n?|\n/)
              .map((s) => "    " + s)
              .join("\n") +
            "\n",
        )
        .join("")
    );
  return (
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
    escape(title) +
    "</title><style>body{font:16px/1.6 system-ui;color:#162739;background:#f3f6fa;max-width:980px;margin:4vw auto;padding:16px}section{padding:1em 2em;background:white;border-left:4px solid #17776d;margin:1em 0;overflow-wrap:anywhere}pre{white-space:pre-wrap}</style><h1>" +
    escape(title) +
    "</h1>" +
    sections
      .map(
        ([heading, lines]) =>
          "<section><h2>" +
          escape(heading) +
          "</h2><pre>" +
          escape(lines.join("\n")) +
          "</pre></section>",
      )
      .join("")
  );
}

export function reportCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { db: { type: "string" }, out: { type: "string" }, format: { type: "string" } },
  });
  const [cmd, id] = positionals;
  const fmt = values.format ?? "json";
  if (
    !values.db ||
    !id ||
    positionals.length !== 2 ||
    !cmd ||
    !["create", "show", "export"].includes(cmd) ||
    (cmd === "show" ? values.out !== undefined : !values.out) ||
    (cmd !== "export" && values.format !== undefined) ||
    !formats.some((f) => f === fmt)
  )
    throw Error("Invalid report arguments");
  const report = cmd === "create" ? capture(values.db, id) : readReport(id);
  const view = compare(values.db, report);
  if (cmd === "show") return view;
  const data = cmd === "create" ? JSON.stringify(report, null, 2) : render(view, fmt as Format);
  writeFileSync(values.out!, data, { flag: "wx", mode: 0o600 });
  return { file: values.out, status: view.status, changed: view.changed };
}
