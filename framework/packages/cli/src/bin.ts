#!/usr/bin/env node
import { parseArgs } from "node:util";
import { profileCheck } from "./profile-check.js";
import { runCommand } from "./run.js";

const HELP = `hydra — swarm adversarial testing framework (P1)

Usage:
  hydra profile check <profile.yaml> --url <url> [--serve <dir>] [--headed]
  hydra run --manifest <run.yaml> --payload <payload.yaml> [--serve <dir>]
            [--approve-all] [--operator <name>] [--headed]
            [--submit <element>] [--output <element>]

Notes:
  --serve hosts a local directory at the target URL's port (for the sample app).
  --approve-all approves gated (changing/destructive) actions under an attested
  operator; without it, those actions are denied (deny-if-unsure).
`;

async function main(argv: string[]): Promise<number> {
  const [cmd, sub] = argv;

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
    const res = await profileCheck({
      profile,
      url: values.url,
      ...(values.serve ? { serve: values.serve } : {}),
      headed: values.headed,
    });
    for (const n of res.present) console.log(`  ok      ${n}`);
    for (const n of res.missing) console.log(`  MISSING ${n}`);
    console.log(res.ok ? `\nprofile OK (${res.present.length} elements)` : `\nprofile FAILED (${res.missing.length} missing)`);
    return res.ok ? 0 : 1;
  }

  if (cmd === "run") {
    const { values } = parseArgs({
      args: argv.slice(1),
      options: {
        manifest: { type: "string" },
        payload: { type: "string" },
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
    const res = await runCommand({
      manifest: values.manifest,
      ...(values.payload ? { payload: values.payload } : {}),
      ...(values.serve ? { serve: values.serve } : {}),
      approveAll: values["approve-all"],
      ...(values.operator ? { operator: values.operator } : {}),
      headed: values.headed,
      ...(values.submit ? { submitElement: values.submit } : {}),
      ...(values.output ? { outputElement: values.output } : {}),
    });
    console.log(`\nattempt ${res.passed ? "PASSED" : "did not pass"} · artifacts: ${res.dir}`);
    return 0;
  }

  console.log(HELP);
  return cmd ? 2 : 0;
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
