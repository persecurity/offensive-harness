# HYDRA roadmap

P7 adds a local web monitor, browser stop controls and versioned review reports.
The [specification](SPEC.md) defines module boundaries and the state machine.

## Phases

| Phase | Status | Deliverable | Acceptance criterion |
|---|---|---|---|
| P0 | Implemented | Contracts, workspace and CI | The build exports JSON Schemas. |
| P1 | Implemented | Browser driver, profile, trace and deterministic judge | A local attempt produces a trace and a verdict. |
| P1.5 | Implemented | Policy checks, durable audit and review gate | A denial leaves an audit record. |
| P2 | Implemented | TestTree, state machine, SQLite, checkpoints and event bus | Recovery verifies the committed tree after a process interruption. |
| P3 | Implemented | Parsing and a local evidence store | Each observation resolves to a verified source record after restore. |
| P4 | Implemented | Evaluation, review and retests | A human reviews a specific evidence version. Changes mark prior decisions as stale. |
| P5 | Implemented | Typesense and Neo4j | Both indexes support reconstruction from source records. |
| P6 | Implemented | Reasoning and generation for local fixtures | An operator can inspect a proposed plan before import. |
| P7 | Implemented | Web interface, monitoring and reports | Each report links to versioned evidence and flags stale decisions and reports. |

## P2 deliverables

| ID | Component | Verification |
|---|---|---|
| T2.1 | TestPlan, TestTree, TestStatus, TestChange and TreeEvent | The export script generates five additional schemas. |
| T2.2 | Parent and dependency graphs | Validation rejects cycles, missing nodes, duplicate IDs and invalid group dependencies. |
| T2.3 | Status transitions and coverage | A pass requires evidence and a reviewer. Technical errors do not count as reviews. |
| T2.4 | SQLite store | A failed event insert rolls back the checkpoint. A stale revision cannot overwrite it. |
| T2.5 | Local event bus | Subscribers receive independent copies after commit. A cursor selects later events. |
| T2.6 | Recovery | Replay detects missing history. A process interruption preserves committed changes. |
| T2.7 | CLI | Separate commands create, inspect, update and verify a local project. |

P2 stores records only. It never schedules a browser action.
The previous proposal for a matrix scheduler and budget enforcement remains outside the current milestones.
The CLI accepts reviewer IDs as local attestations. P4 provides a CLI for review.

## P3 deliverables

The [evidence design](SPEC.md#121-local-evidence-store-p3) defines the storage and review rules.
P0 and P1 in the priority column mean essential and secondary work within each phase.

| ID | Priority | Component | Acceptance check |
|---|---|---|---|
| T3.1 | P0 | `Observation`, `Evidence`, `EvidenceSet` and `SourceRef` | Schema export includes all four contracts. Validation rejects incomplete references. |
| T3.2 | P0 | Trace parser | Each observation identifies one source record, even when two records contain identical text. |
| T3.3 | P0 | Local evidence store | Evidence remains readable after removal of the temporary attempt directory. |
| T3.4 | P0 | Integrity and deduplication | A second import reuses identical bytes. Verification detects changed or truncated files. |
| T3.5 | P0 | TestTree links | An interrupted write leaves no committed link to an incomplete artifact. |
| T3.6 | P0 | Evidence versions | A link change increments only the affected leaf’s evidence version. A duplicate import leaves it unchanged. |
| T3.7 | P0 | Review submission | Missing, corrupt or unrelated evidence blocks submission. The tree revision stays unchanged. |
| T3.8 | P1 | Local export and restore | A round trip preserves IDs, versions and source links. The export excludes unredacted data. |
| T3.9 | P1 | Retention | Cleanup preserves historical references, active imports and files within the grace period. |

[ADR-0013](adr/0013-local-evidence.md) defines the schema 2 migration and the attempt binding.
Regression tests preserve P2 history and reject missing links before review.
The store accepts JSON evidence only. Media verification remains future work.

## P4 deliverables

The [review design](SPEC.md#111-evidence-quality-and-review-p4) separates evidence quality from the verdict and the human decision.

| ID | Priority | Component | Acceptance check |
|---|---|---|---|
| T4.1 | P0 | Evidence quality | Reviewers can distinguish missing evidence, failed reads, corrupt files and pending verification. |
| T4.2 | P0 | Review interface and stale decisions | The interface rejects a decision for an old version. History retains the previous decision. |
| T4.3 | P0 | Retest history | A new attempt links to its predecessor and preserves the earlier evidence, configuration and review. |
| T4.4 | P0 | Model telemetry | A synthetic call records sizes, usage, latency and cost without prompt or response text. |
| T4.5 | P1 | Model evaluation records | Each assessment identifies the model, rubric, attempt and evidence version. Only a human can finalize the decision. |
| T4.6 | P1 | Counterevidence | Reviewers can inspect conflicting observations and record limitations before a decision. |
| T4.7 | P1 | Provider configuration | The adapter validates the model and rejects unsupported options before a request. |
| T4.8 | P0 | Global stop | A stop closes all local contexts and prevents further actions until an explicit restart. |

[ADR-0014](adr/0014-versioned-review.md) defines P4. SQLite schema 2 remains unchanged.
The review CLI retains individual decisions and model receipts in the event history.
Tests use synthetic model responses. A live provider call requires explicit consent.
The global stop applies to local browser processes that share a control directory.

## P5 deliverables

| ID | Deliverable | Acceptance check |
|---|---|---|
| T5.1 | Typesense index | A rebuild preserves observation IDs and source pointers. |
| T5.2 | Neo4j relationships | Each review links to the correct attempt and version after a rebuild. |

[ADR-0015](adr/0015-local-search.md) defines P5. The CLI rebuilds each index from verified local records.
The schema export includes `SearchDocument` and `IndexedReview`. SQLite retains schema 2.

## P6 deliverables

| ID | Deliverable | Acceptance check |
|---|---|---|
| T6.1 | Requirement proposals | An operator can inspect dependencies before import. |
| T6.2 | Synthetic local cases | Schema validation rejects incomplete proposals. A proposal never starts a browser. |

[ADR-0016](adr/0016-local-planning.md) defines P6. The CLI reports missing fixtures before proposal generation.
Import preserves the existing tree format. The operator retains the proposal file with its synthetic examples.

## P7 deliverables

| ID | Deliverable | Acceptance check |
|---|---|---|
| T7.1 | Local monitor and stop control | The interface reports the state of each context after a stop. |
| T7.2 | Versioned reports | A changed version marks affected reports as stale. |

[ADR-0017](adr/0017-local-monitor-and-reports.md) defines P7. The monitor separates the stop marker from each context state.
Reports use SQLite and the evidence directory directly. Each comparison checks current versions and review status.
The CLI and monitor support JSON, Markdown and HTML exports.
Remote archives remain optional future work.

## Local example

This example starts with the P2 tree and continues with P3 evidence.

Use Node.js 24 and pnpm. Run the commands from the framework directory.
Use a dedicated database. The example uses a new run ID in that database.

1. Install the dependencies with `pnpm install --frozen-lockfile`.
2. Build the packages with `pnpm build`.
3. Create the tree with `node packages/cli/dist/bin.js tree init examples/test-plan.yaml --db qa.sqlite`.
4. Read the checkpoint with `node packages/cli/dist/bin.js tree show qa-demo --db qa.sqlite`.
5. Mark the first leaf ready with `node packages/cli/dist/bin.js tree update qa-demo examples/test-change.yaml --revision 1 --db qa.sqlite`.
6. Read the change with `node packages/cli/dist/bin.js tree history qa-demo --after 1 --db qa.sqlite`.
7. Verify the checkpoint with `node packages/cli/dist/bin.js tree resume qa-demo --db qa.sqlite`.

The last command returns revision 2. The masking test is ready.
The report test waits for the masking test to pass.

### Evidence example

Use synthetic data only. The archive contains the complete redacted trace, even if you select one observation.
Use a new archive path and a separate restore database.

1. Start the leaf with `node packages/cli/dist/bin.js tree update qa-demo examples/test-start.yaml --revision 2 --db qa.sqlite`.
2. Import evidence with `node packages/cli/dist/bin.js evidence import qa-demo masking examples/test-trace.jsonl --revision 3 --db qa.sqlite`.
3. Inspect the IDs with `node packages/cli/dist/bin.js evidence list qa-demo --db qa.sqlite`.
4. Verify all versions with `node packages/cli/dist/bin.js evidence verify qa-demo --db qa.sqlite`.
5. Export the run with `node packages/cli/dist/bin.js evidence export qa-demo qa-archive.json --db qa.sqlite`.
6. Restore the run with `node packages/cli/dist/bin.js evidence restore qa-archive.json --db restored.sqlite`.
7. Verify the restored files with `node packages/cli/dist/bin.js evidence verify qa-demo --db restored.sqlite`.

The restored tree has revision 4. The masking leaf has evidence version 1.

### Review submission

The sample only applies to the unchanged example trace and plan.
The command checks the ID and the version before it submits the evidence.
It leaves the decision to a reviewer.

1. Run `node packages/cli/dist/bin.js tree update qa-demo examples/test-submit.yaml --revision 4 --db restored.sqlite`.
2. Run `node packages/cli/dist/bin.js tree resume qa-demo --db restored.sqlite`.
3. Check that the masking leaf has status `awaiting_review` at revision 5.

### Human review and retest

Use the restored example at revision 5. The synthetic reviewer records an inconclusive decision.
The retest reserves an ID. It starts no browser.

1. Run `node packages/cli/dist/bin.js review show qa-demo masking --db restored.sqlite`.
2. Run `node packages/cli/dist/bin.js review configure qa-demo examples/review-config.yaml --revision 5 --db restored.sqlite`.
3. Run `node packages/cli/dist/bin.js review decide qa-demo examples/review-decision.yaml --revision 6 --db restored.sqlite`.
4. Run `node packages/cli/dist/bin.js review retest qa-demo examples/review-retest.yaml --revision 7 --db restored.sqlite`.
5. Run `node packages/cli/dist/bin.js review show qa-demo masking --db restored.sqlite`.
6. Check the previous decision in `decisions`.
7. Check the reservation for `attempt-2` in `leaf.retest`.

Use `hydra run --attempt attempt-2` for a real retest. The import accepts only the reserved ID.

## Local indexes

Continue from the retest reservation in the previous example.
Use dedicated services on the loopback interface. Keep one stable project ID for this database.
A rebuild replaces the index for the selected project and run.

1. Run `node packages/cli/dist/bin.js memory preview qa-demo --project demo --db restored.sqlite`.
2. Start local Typesense and Neo4j services.
3. Export `TYPESENSE_API_KEY` and `NEO4J_PASSWORD` in the shell.
4. Run `node packages/cli/dist/bin.js memory rebuild qa-demo --project demo --db restored.sqlite`.
5. Run `node packages/cli/dist/bin.js memory status qa-demo --project demo --db restored.sqlite`.
6. Check that both services report `current`.
7. Run `node packages/cli/dist/bin.js memory search qa-demo Mask --history --project demo --db restored.sqlite`.
8. Run `node packages/cli/dist/bin.js memory reviews qa-demo masking --project demo --db restored.sqlite`.
9. Check that the previous decision has `stale: true`.

The CLI uses `http://127.0.0.1:8108`, `bolt://127.0.0.1:7687` and user `neo4j` by default.
The variables `TYPESENSE_URL`, `NEO4J_URI` and `NEO4J_USER` override these defaults.
The CLI reads the process environment. It does not load `.env` automatically.
The option `--target typesense` or `--target neo4j` limits a rebuild or status check to one service.

## Local proposal

This example requires a build. It uses no external services.
Choose a new output file. Shell redirection overwrites an existing file.

1. Run `node packages/cli/dist/bin.js plan check examples/plan-brief.yaml`.
2. Check that `gaps` is empty.
3. Run `node packages/cli/dist/bin.js plan propose examples/plan-brief.yaml > proposal.json`.
4. Run `node packages/cli/dist/bin.js plan inspect proposal.json`.
5. Check the synthetic inputs and expected results.
6. Verify that only `trim` appears in `eligibleForReady`.
7. Run `node packages/cli/dist/bin.js plan import proposal.json --db local-plan.sqlite`.
8. Run `node packages/cli/dist/bin.js tree resume local-review --db local-plan.sqlite`.
9. Verify that all three leaves have status `planned`.

## Local monitor and reports

Continue from the local proposal example. Use new file names for the snapshot and export.
Keep the monitor URL private. The stop button affects all runs that share the control directory.

1. Run `node packages/cli/dist/bin.js report create local-review --db local-plan.sqlite --out snapshot.json`.
2. Run `node packages/cli/dist/bin.js report show snapshot.json --db local-plan.sqlite`.
3. Check that the status is `current`.
4. Run `node packages/cli/dist/bin.js monitor local-review --db local-plan.sqlite --report snapshot.json`.
5. Open the URL from the terminal.
6. Inspect the context table and the three leaves.
7. Save `{"nodeId":"trim","status":"ready"}` in a new file named `ready.json`.
8. Run `node packages/cli/dist/bin.js tree update local-review ready.json --revision 1 --db local-plan.sqlite` in another terminal.
9. Check that the monitor reports `stale` and lists `trim` within the next refresh period.
10. Run `node packages/cli/dist/bin.js report export snapshot.json --db local-plan.sqlite --format html --out review.html`.
11. Check the revision and status in `review.html`.
12. Press Ctrl+C in the monitor terminal.

The monitor captures a new snapshot at startup if you omit `--report`.
The [evidence example](#evidence-example) supplies a run with evidence references.
Use `hydra evidence read <runId> <evidenceId> --db <file>` to inspect a referenced record.

## Acceptance checks

1. Run `pnpm typecheck`.
2. Run `pnpm lint`.
3. Run `pnpm test`.
4. Run `pnpm schema:export`.
5. Run `node packages/execution/test/scope.browser.mjs` after a build.
6. Run `node packages/execution/test/pages.browser.mjs` after a build.
7. Run `node packages/execution/test/stop.browser.mjs` after a build.
8. Run `node packages/execution/test/monitor.browser.mjs` after a build.
9. Run `node packages/cli/test/login.browser.mjs` after a build.
10. Run `pnpm test:memory` after a build with Docker available.

GitHub runs checks 1 to 9 from `.github/workflows/framework.yml` in the top folder of the repository.

Each new phase requires regression tests, an updated specification and decision records for architecture changes.
