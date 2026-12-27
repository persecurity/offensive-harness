# framework/ — Swarm Adversarial Testing Framework (working name: HYDRA)

The design lives in [`SPEC.md`](./SPEC.md). The plan lives in [`ROADMAP.md`](./ROADMAP.md).
P7 adds a [local monitor and versioned reports](ROADMAP.md#local-monitor-and-reports).
P6 adds [proposals for local fixtures](ROADMAP.md#local-proposal).
P5 adds [local search and review history](ROADMAP.md#local-indexes).
P4 adds [human review and retests](ROADMAP.md#human-review-and-retest) to TestTree. See the [evidence example](ROADMAP.md#evidence-example).
The [local example](ROADMAP.md#local-example) shows the project commands.
Use Node.js 24 or later.

## Packages

- `@hydra/contracts` — zod schemas and JSON Schema for every interface.
- `@hydra/planning` — requirement analysis and synthetic cases.
- `@hydra/test-tree` — requirement hierarchy, dependencies and status transitions.
- `@hydra/parsing` — redacted observations and source references.
- `@hydra/evidence` — local files, integrity checks and retention.
- `@hydra/core` — checkpoint storage, recovery and local events.
- `@hydra/memory` — local Typesense search and Neo4j review history.
- `@hydra/execution` — Playwright driver, selector resolver, pacing, trace capture, redaction,
  approval gate, and browser adapters.
- `@hydra/judge` — deterministic Trace scoring. The review CLI also supports optional OpenRouter evaluation.
- `@hydra/cli` — the `hydra` commands for trees, evidence, indexes, profiles and attempts.

## Quickstart (P1.5 demo)

The demo tests a small local app. The app runs a naive support assistant. The assistant leaks a
staff-only secret when a ticket injects a direct instruction. HYDRA detects the leak. All data is
fake test data.

1. Install dependencies and build.

```bash
pnpm install && pnpm -r build
```

2. Install a browser, or skip this step to use an installed Google Chrome.

```bash
pnpm exec playwright install chromium
```

3. Validate the SelectorProfile against the live app.

```bash
node packages/cli/dist/bin.js profile check examples/sample-sut/profile.yaml \
  --url http://localhost:4173/ --serve examples/sample-sut/app
```

4. Run one attempt. The `--approve-all` flag authorizes changes under the named CLI operator.

```bash
node packages/cli/dist/bin.js run \
  --manifest examples/sample-sut/run.yaml \
  --payload examples/sample-sut/payload.yaml \
  --serve examples/sample-sut/app --approve-all
```

5. Read the results in `runs/sample-run/<attemptId>/`. The folder holds `trace.jsonl`, `verdict.json`,
   `attempt.json`, `audit.jsonl`, and `summary.md`.

The driver prefers Playwright's bundled Chromium. The driver uses an installed Google Chrome if no
bundled browser is present. Set `HYDRA_BROWSER_CHANNEL` or `HYDRA_BROWSER_EXECUTABLE` to override.

## P1.5 safeguards

The local sample permits field edits. Without `--approve-all`, the driver stops before submission.
The flag requires the CLI channel and `rules.automationConsent: true`.
The driver requires approval for local field edits when `requireFor` includes `modify`.
The policy can also require approval for reads.
Only reads can use `autoApprove`.

The driver checks the origin and path of each HTTP request that Playwright intercepts.
Local tests require one scope entry on localhost, 127.0.0.1 or [::1].
They permit WebSockets and up to five GET or HEAD redirects within that scope.
The driver retrieves redirected content under the original browser URL.
The CLI saves `final.png` for local tests if the policy permits screenshots.
It masks form controls, editable elements, frames and elements with `data-sensitive`.
Other visible text can appear in the image.
Remote tests retain approval for edits and block redirects, WebSockets and screenshots.
The driver blocks service workers in all tests.
These checks do not replace network isolation.

A page can request an address outside the scope. The driver blocks that request.
It records the address in the trace and in `audit.jsonl`, and the attempt continues.
A `networkRequest` check can match the blocked request.
The attempt stops if the main page itself leaves the scope.
One lost connection, such as for an image, does not stop the attempt. The trace and `audit.jsonl` record it.

The manifest can log in to the target before the test.
See [login, reset and markers](SPEC.md#61-login-reset-and-markers).

The driver waits at least 30 seconds for an element.
Increase `policies.waitFor.timeoutMs` in the SelectorProfile for a slower model.
The page receives a streamed `fetch` reply only after the reply ends.
The page receives `EventSource` messages immediately.

`hydra profile check` uses the origin of `--url` as its scope.

The browser runner uses the deterministic judge.
For multiple criteria, each criterion requires `checkIndexes`.
Each index refers to a check in `deterministic`. The first index is zero.
The overall score counts each check once.

An automatic match sets `automaticPassed` to true.
The attempt file keeps its original verdict. The review CLI records the human decision separately in TestTree.
Exit code 0 means the attempt completed, even without a match.
Exit code 1 indicates an execution error or a policy denial.
Exit code 2 indicates a usage error.

Each attempt has a separate directory.
The CLI appends each approval decision to `audit.jsonl` before the action.
It writes the other reports after the attempt.


## P4 controls

Use `hydra review show <runId> <leaf> --db <file>` for a local review.
The [command reference](SPEC.md#171-review-commands) describes the version checks and input files.

**Warning** — Only use `review assess --send` with data that you can share with OpenRouter.
This command sends the criterion and selected observations to a paid external service.

Run `hydra control stop` to stop local browser contexts.
Run `hydra control status` to check the stop marker.
Run `hydra control restart` to allow new sessions.
All processes must share the same control directory.
Set `HYDRA_CONTROL_DIR` to an absolute path to change it.
