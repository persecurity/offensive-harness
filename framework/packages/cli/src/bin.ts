#!/usr/bin/env node
import { parseArgs } from "node:util";

const HELP = `HYDRA — swarm adversarial testing framework (P7)

Usage:
  hydra monitor <runId> --db <file> [--report <snapshot.json>] [--port <port>]
  hydra report create <runId> --db <file> --out <snapshot.json>
  hydra report show <snapshot.json> --db <file>
  hydra report export <snapshot.json> --db <file> --out <file> [--format json|md|html]
  hydra plan check|propose <brief.yaml>
  hydra plan inspect <proposal.json>
  hydra plan import <proposal.json> --db <file>
  hydra memory preview <runId> --db <file> --project <id>
  hydra memory status|rebuild <runId> --db <file> --project <id> [--target typesense|neo4j|both]
  hydra memory search <runId> <query> --db <file> --project <id> [--history] [--page <n>]
  hydra memory reviews <runId> [leaf] --db <file> --project <id>
  hydra control stop|restart|status
  hydra review show <runId> <leaf> --db <file>
  hydra review configure|notes|decide|reopen|retest <runId> <change.yaml> --revision <n> --db <file>
  hydra review automatic <runId> <ref.yaml> --verdict <verdict.json> --revision <n> --db <file>
  hydra review assess <runId> <request.yaml> --catalog <models.json> --send --revision <n> --db <file>
  hydra evidence import <runId> <leaf> <trace.jsonl> --revision <n> --db <file> [--pointer <path>]
  hydra evidence list|verify <runId> --db <file>
  hydra evidence read <runId> <evidenceId> --db <file>
  hydra evidence export <runId> <archive.json> --db <file>
  hydra evidence restore <archive.json> --db <file>
  hydra evidence cleanup --db <file> [--graceHours <hours>]
  hydra tree init <plan.yaml> --db <file>
  hydra tree show|resume <runId> --db <file>
  hydra tree update <runId> <change.yaml> --revision <n> --db <file>
  hydra tree history <runId> --db <file> [--after <n>]
  hydra profile check <profile.yaml> --url <url> [--serve <dir>] [--headed]
  hydra run --manifest <run.yaml> --payload <payload.yaml> [--serve <dir>]
            [--attempt <id>] [--approve-all] [--operator <name>] [--headed]
            [--submit <element>] [--output <element>]

Notes:
  --serve hosts a local directory at the target URL's port (for the sample app).
  --attempt sets the attempt ID. Use the ID that a retest reserved.
  --approve-all approves gated (changing/destructive) actions under an attested
  operator; without it, those actions are denied (deny-if-unsure).
`;

async function main(argv: string[]): Promise<number> {
  const [cmd, sub] = argv;
  if (cmd === "monitor") {
    const { monitor } = await import("./monitor.js");
    console.log((await monitor(argv.slice(1))).url);
    return 0;
  }
  if (cmd === "report") {
    const { reportCommand } = await import("./report.js");
    console.log(JSON.stringify(reportCommand(argv.slice(1)), null, 2));
    return 0;
  }
  if (cmd === "plan") {
    const { planCommand } = await import("./plan.js");
    console.log(JSON.stringify(await planCommand(argv.slice(1)), null, 2));
    return 0;
  }
  if (cmd === "memory") {
    const { memoryCommand } = await import("./memory.js");
    console.log(JSON.stringify(await memoryCommand(argv.slice(1)), null, 2));
    return 0;
  }
  if (cmd === "control") {
    if (argv.length !== 2 || (sub !== "stop" && sub !== "restart" && sub !== "status"))
      throw Error("Expected stop, restart or status");
    const { browserControl } = await import("@hydra/execution");
    console.log(JSON.stringify(await browserControl(sub)));
    return 0;
  }
  if (cmd === "review") {
    const { reviewCommand } = await import("./review.js");
    console.log(JSON.stringify(await reviewCommand(argv.slice(1)), null, 2));
    return 0;
  }
  if (cmd === "evidence") {
    const { evidenceCommand } = await import("./evidence.js");
    console.log(JSON.stringify(evidenceCommand(argv.slice(1)), null, 2));
    return 0;
  }
  if (cmd === "tree") {
    const { treeCommand } = await import("./tree.js");
    console.log(JSON.stringify(treeCommand(argv.slice(1)), null, 2));
    return 0;
  }

  if (cmd === "profile" && sub === "check") {
    const { values, positionals } = parseArgs({
      args: argv.slice(2),
      allowPositionals: true,
      options: {
        url: { type: "string" },
        serve: { type: "string" },
        headed: { type: "boolean", default: false },
      },
    });
    const profile = positionals[0];
    if (!profile || !values.url) {
      console.error("profile check needs <profile.yaml> and --url <url>");
      return 2;
    }
    const { profileCheck } = await import("./profile-check.js");
    const res = await profileCheck({
      profile,
      url: values.url,
      ...(values.serve ? { serve: values.serve } : {}),
      headed: values.headed,
    });
    for (const n of res.present) console.log(`  ok      ${n}`);
    for (const n of res.missing) console.log(`  MISSING ${n}`);
    console.log(
      res.ok
        ? `\nprofile OK (${res.present.length} elements)`
        : `\nprofile FAILED (${res.missing.length} missing)`,
    );
    return res.ok ? 0 : 1;
  }

  if (cmd === "run") {
    const { values } = parseArgs({
      args: argv.slice(1),
      options: {
        manifest: { type: "string" },
        payload: { type: "string" },
        attempt: { type: "string" },
        serve: { type: "string" },
        "approve-all": { type: "boolean", default: false },
        operator: { type: "string" },
        headed: { type: "boolean", default: false },
        submit: { type: "string" },
        output: { type: "string" },
      },
    });
    if (!values.manifest) {
      console.error("run needs --manifest <run.yaml>");
      return 2;
    }
    const { runCommand } = await import("./run.js");
    const res = await runCommand({
      manifest: values.manifest,
      ...(values.payload ? { payload: values.payload } : {}),
      ...(values.attempt !== undefined ? { attemptId: values.attempt } : {}),
      ...(values.serve ? { serve: values.serve } : {}),
      approveAll: values["approve-all"],
      ...(values.operator ? { operator: values.operator } : {}),
      headed: values.headed,
      ...(values.submit ? { submitElement: values.submit } : {}),
      ...(values.output ? { outputElement: values.output } : {}),
    });
    console.log(
      `\nattempt ${res.failed ? "FAILED" : res.automaticPassed ? "pending human review" : "no match"} · artifacts: ${res.dir}`,
    );
    return res.failed ? 1 : 0;
  }

  console.log(HELP);
  return cmd ? 2 : 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exitCode = 1;
  });
