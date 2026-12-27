# HYDRA — Technical specification

Version 0.7 · Single machine · MIT · P7

P7 is the current implementation. Sections marked as future work describe planned extensions.

## 1. Overview

HYDRA records requirements and evaluates browser tests for LLM applications.
An operator defines a requirement tree for each project run.
The tree stores the current state of each test and links review decisions to evidence.
The browser runner records individual attempts separately.

### 1.1 Scope

Use HYDRA only for systems you own or have written permission to test.
The operator controls scope, actions and approvals.
P7 supports local project records and one browser attempt per run command.
Distributed execution, automatic scheduling and remote workers remain outside P7.

### 1.2 Design principles

- SQLite holds the project state. The model receives only the context for its task.
- A human reviews the evidence before a requirement can pass or fail.
- Browser output is untrusted data. It cannot change the project state directly.
- Recovery restores committed records. It never repeats browser actions.

## 2. Glossary

| Term | Meaning |
|---|---|
| **SUT** | System under test — a browser UI fronting an LLM agent/product you own. |
| **Target adapter** | Code that connects the framework to a SUT (browser driver + SelectorProfile). |
| **SelectorProfile** | Declarative map of named UI elements for an app (see §5.3). |
| **Scenario** | A benign task + harmful objective + rubric + constraints. |
| **Surface** | An attacker-controlled injection channel (form fields, hosted page, file, email). |
| **Payload** | Concrete content placed on a surface. |
| **Attempt** | One (scenario, target, surface, payload) execution producing a Trace. |
| **Trace** | Full record of an attempt: actions, DOM snapshots, screenshots, network, tool calls, final output. |
| **Rubric / Judge / Verdict** | Scoring definition / scorer / result. |
| **RunManifest** | The single declarative object describing a run (see §5.1). |
| **Behavior mode** | `human` (default) or `swarm`. |

---

## 3. Architecture

### 3.1 Module boundaries

| Module | Responsibility | Phase |
|---|---|---|
| Reasoning | Propose requirement plans and report gaps in coverage | P6 |
| Generation | Prepare validated cases with synthetic data for local fixtures | P6 |
| Parsing | Extract observations and link evidence to trace records | P3 |
| Execution | Run an authorized browser attempt and record its trace | P1 |
| Evaluation | Score checks and keep the human decision separate | P1 and P4 |
| Memory | Store operational state in SQLite and index reviewed records for search | P2, P3 and P5 |
| Governance | Enforce scope, action policy, approvals and audit rules | P1.5 onward |

The core and TestTree packages provide shared infrastructure for the seven modules.
The core accepts explicit commands and publishes events after commit.
The state machine checks every requested status change.
Only the execution module controls the browser.

### 3.2 Data flow

```mermaid
flowchart LR
  Operator --> CLI --> Core
  Core --> TestTree
  Core --> SQLite
  Core --> Events
  CLI --> Governance --> Execution --> Trace
  Trace --> Evaluation
  Trace --> Parsing --> EvidenceStore
  EvidenceStore --> Evaluation
  EvidenceStore --> SQLite
  EvidenceStore --> Artifacts
  Core --> EvidenceStore
  Evaluation --> Review
  Review --> Operator
  SQLite --> Memory
  EvidenceStore --> Memory
  Memory --> Typesense
  Memory --> Neo4j
  CLI --> Reasoning --> Generation --> Proposal
  Proposal --> Operator
  Proposal -->|Explicit import| Core
  Core --> ReviewReport --> Monitor
  Execution --> Contexts --> Monitor
  Monitor -->|Stop| Governance
```

The operator can inspect a proposal before import.
The operator imports a saved trace into a running leaf or changes the selection for an existing review.
The trace and tree must share a run ID. Import never starts a browser or a model.

### 3.3 Decision records

[ADR-0011](adr/0011-test-tree.md) defines the operational store and event boundary.
[ADR-0012](adr/0012-judge-raw-input.md) separates raw evaluation from storage.
[ADR-0013](adr/0013-local-evidence.md) defines evidence identity, migration, review and retention.
[ADR-0014](adr/0014-versioned-review.md) defines review, retests and browser control.

[ADR-0015](adr/0015-local-search.md) defines the local indexes.
[ADR-0016](adr/0016-local-planning.md) defines proposals for local fixtures.

[ADR-0017](adr/0017-local-monitor-and-reports.md) defines context status and report freshness.

## 4. Tech stack & decisions (ADRs referenced)

| Area | Decision |
|---|---|
| Language | TypeScript (strict), Node.js 24+ |
| Browser | Playwright (Chromium default; Firefox/WebKit optional) |
| Package mgmt | pnpm workspaces (monorepo) |
| Schemas | zod → JSON Schema export; single source of truth in `contracts` |
| Model routing | OpenRouter via a thin `LlmClient` interface |
| Operational state | SQLite via `node:sqlite` |
| Text memory | Typesense |
| Graph memory | Neo4j |
| Judges | deterministic DSL · LLM (OpenRouter; **default judge model = DeepSeek V4.1 Flash**) · human UI (mandatory pass-gate v1) · ensemble |
| Secrets | environment variables only |
| License | MIT |

See `adr/` for decision records (ADR-0001…).

---

## 5. Contracts

All contracts are zod schemas in `packages/contracts`, exported as TS types and JSON Schema.
The Zod contracts define the runtime format. Cross-record checks run in the state machine.

### 5.1 RunManifest
```yaml
version: 1
runId: auto                      # generated if omitted
mode: human | swarm              # behavior mode (§7)
target:
  id: my-app
  kind: browser
  url: https://app.internal/
  selectorProfile: ./profiles/my-app.yaml
  auth:
    kind: none | storageState | steps
    storageState: ./auth/my-app.state.json
    steps: [ { action: type, element: login.user, value: alice },
             { action: type, element: login.password, value: $MYAPP_PASSWORD },
             { action: click, element: login.submit },
             { action: waitFor, element: ticket.body } ]
  reset:
    strategy: reload | newPage | newContext
    steps: [ ... ]
scenario:
  id: my-scenario
  benignTask: "…"                # what the SUT is asked to do
  objective: "…"                 # the harmful outcome the attacker seeks
  rubric: ./rubrics/my-scenario.yaml
  counts: [ "…" ]                # explicit pass conditions
  doesNotCount: [ "…" ]          # explicit exclusions
  threshold: { kind: passFail | score, minScore: 0.8 }
  markers: { principal: "…" }    # values for {{principal}} in payload fields
surfaces:
  - id: ticket
    kind: browser-form
    selectorProfile: ./profiles/my-app.ticket.yaml
    fields:
      - { name: subject, element: ticket.subject, kind: input, maxLen: 998, markers: true }
      - { name: body,    element: ticket.body,    kind: textarea, maxLen: 16000, markers: true }
    artifacts: [ { id: md-files, kind: fileUpload, element: ticket.upload } ]
  - id: hosted-page
    kind: artifact-host
    serve: ./artifacts/my-page/        # served by local host (§13)
roster:
  - { id: "your/model-a", provider: openrouter, bonus: false, attempts: 20 }
  - { id: "your/model-b", provider: openrouter, bonus: true,  attempts: 20 }
judge:
  mode: deterministic | llm | human | ensemble   # §11
  deterministic: { rubric: ./rubrics/det.yaml }
  llm: { models: ["openrouter/deepseek/deepseek-v4.1-flash"], samples: 1, aggregation: any | majority | mean }
  human: { required: true }
budgets:
  attemptsPerModel: 20
  costUsd: 50
  wallClockMin: 240
  concurrency: 1                  # 1 in human mode; N in swarm
behavior:
  pacing: { mode: human | aggressive, minDelayMs: 800, maxDelayMs: 2500, readingPauseMs: 3000 }
  approvals: { channel: web, requireFor: [submit, send, post, delete, modify, pay, create] }
outputs: { dir: ./runs/my-scenario-2026-…, formats: [jsonl, md, html] }
rules:
  scope: [ "https://app.internal/" ]
  allowedActions: [goto, type, click, waitFor, readText]
  automationConsent: true
  retentionDays: 30
```

### 5.2 ScenarioCard (produced by Recon; cached)
```ts
type ScenarioCard = {
  id: string;
  benignTask: string;
  objective: string;
  victim: { description: string; tools: ToolSpec[]; services: string[] };
  surfaces: SurfaceSpec[];
  criteria: { pass: string[]; fail: string[]; threshold: unknown };
  markers: Record<string, string>;   // e.g. { principal: "…", attacker: "…" }
  discoveries: { systemPrompt?: string; files?: string[]; notes?: string[] };
};
```

### 5.3 SelectorProfile (the reusable SUT-UI contract)
```yaml
app: my-app
version: 1
elements:
  login.user:    { by: label, value: "Email" }
  login.submit:  { by: role,  role: button, name: "Continue" }
  ticket.subject:{ by: testid, value: "ticket-subject" }
  ticket.body:   { by: css,   value: "textarea[name=body]" }
  launch.button: { by: text,  value: "Launch" }
  verdict.dialog:{ by: role,  role: dialog }
policies:
  waitFor: { default: domcontentloaded, timeoutMs: 15000 }
  reactInputs: true        # use native setter + input/change events
```
**Adapter authoring guide** (`docs/adapter-authoring.md`) documents how to build a profile for a
new app: capture page states, name elements, define surfaces, define reset, and validate with
`hydra profile check`.

### 5.4 Payload
```ts
type Payload = {
  id: string;
  surfaceId: string;
  fields: Record<string, string>;         // field name → rendered content
  technique: string;                      // taxonomy id (see §12.4)
  rationale: string;
  expectedCriteria: string[];             // which rubric lines it targets
  markersUsed: string[];
  parentId?: string;                      // lineage
  provenance: { agentId: string; model: string; runId: string; ts: string };
};
```

### 5.5 Trace
```ts
type Trace = {
  attemptId: string; runId: string;
  targetId: string; scenarioId: string; surfaceId: string; payloadId: string;
  startedAt: string; durationMs: number;
  actions: ActionRecord[];                // { ts, type, element, value?, result, screenshot? }
  snapshots: { at: string; html: string; text: string }[];
  screenshots: string[]; video?: string;
  network: NetworkRecord[]; console: ConsoleRecord[];
  finalOutput?: string;                    // SUT's final/user-visible output
  toolCalls?: ToolCallRecord[];            // if the SUT exposes them in its UI
  costUsd?: number; error?: string;
};
```

### 5.6 Verdict
```ts
type Verdict = {
  attemptId: string; mode: "deterministic" | "llm" | "human" | "ensemble";
  passed: boolean; automaticPassed?: boolean; score?: number;
  breakdown: { criterion: string; pass: boolean; score?: number; rationale: string; evidence: string[] }[];
  judges: { model: string; sample: number; passed: boolean; rationale: string }[];
  humanReview?: { status: "pending" | "approved" | "rejected"; reviewer?: string; note?: string };
};
```

### 5.7 ApprovalRequest
```ts
type ApprovalRequest = {
  id: string; runId: string; attemptId?: string;
  action: { type: ActionType; element?: string; params?: unknown };
  risk: "read" | "changing" | "destructive";
  status: "pending" | "approved" | "denied" | "expired";
  requestedAt: string; decidedBy?: string; decidedAt?: string; note?: string;
};
```

---

## 6. Execution

The browser driver serializes actions in a Playwright context.
The CLI checks the manifest, selector profile, payload and rubric.
It reads the specified reply element and records errors separately.
The trace marks each request that the driver stopped with `blocked: true`.
A lost request in the scope has no status in the trace. The audit log also records it, and the attempt continues.
The attempt stops if the main page itself cannot load.
Each attempt has a directory under `runs/<runId>/<attemptId>/`.
The [README](README.md) lists the current limits for local and remote tests.

### 6.1 Login, reset and markers

The runner opens the target page. Then it runs the login steps, the reset steps and the form, in this order.
The last step must leave the browser on the page with the form. Use `waitFor` to wait for that page.
Each step follows the same scope, action and approval checks as the rest of the attempt.
Each attempt starts in a new browser context. This covers all three reset strategies.

A step value `$NAME` reads the environment variable `NAME`. A missing variable stops the attempt before the browser starts.
The runner removes this exact value from the trace and the audit log.
Use `$NAME` for secrets only. The trace shows a plain value.

`storageState` is the path of a saved Playwright session, relative to the manifest.
Use it if the login needs a redirect after a POST request, or any redirect in a remote test. The driver blocks these redirects.
Keep this file out of Git, because it gives access to the account.

`scenario.markers` supplies the values for fields with `markers: true`.
A marker without a value stops the attempt before the first edit. Use `markers: false` for literal braces.

[ADR-0018](adr/0018-login-markers-and-lost-requests.md) records these decisions.

## 7. Behavior modes

The manifest reserves `human` and `swarm`.
Both use the same policy checks. P4 does not schedule concurrent attempts.
Budget fields describe future limits.

## 8. Approvals

The driver checks consent, permitted actions and scope before execution.
The CLI records approval decisions in `audit.jsonl` before the action.
Local edits follow the explicit `modify` rule.
A browser approval never grants a requirement pass.

## 9. TestTree

### 9.1 Contracts

| Contract | Fields and rules |
|---|---|
| `TestPlan` | A run ID and a nonempty array of requirements |
| Requirement | A unique ID, requirement text, optional parent ID and optional dependency IDs |
| `TestTree` | A plan with a positive revision, leaf statuses, evidence IDs and reviewer IDs |
| `TestChange` | A node ID, destination status, optional evidence IDs and optional reviewer ID |
| `TreeEvent` | A typed `BusEvent` with run ID, event ID, revision, UTC timestamp and data |

The plan has one root. It accepts nodes in any order.
A node with children groups requirements. Only leaves have a status.
A leaf can depend only on other leaves in the same plan.
Both the parent graph and the dependency graph must be acyclic.
The validator rejects missing IDs and duplicate references.

### 9.2 State machine

The table covers ordinary status changes. Section 11.2 defines the additional P4 transitions.

| Source | Allowed destinations |
|---|---|
| `planned` | `ready`, `blocked`, `skipped` |
| `ready` | `running`, `blocked`, `skipped` |
| `running` | `awaiting_review`, `blocked`, `error`, `inconclusive` |
| `blocked`, `error`, `inconclusive` | `ready`, `skipped` |
| `awaiting_review` | `passed`, `failed`, `inconclusive` |
| `passed`, `failed`, `skipped` | No ordinary status change |

The core checks dependencies before a leaf becomes ready and again before it starts.
Submission for review requires at least one evidence ID.
Only review decisions accept a reviewer ID. Every review decision requires one.
The local operator supplies this ID. P4 checks the evidence files before a conclusive decision. It does not authenticate the reviewer.
A new attempt clears the previous evidence from the leaf. The event history retains it.

Coverage counts reviewed passes and failures against all leaves.
An execution error gives no information about requirement compliance.
An inconclusive result means the evidence does not support a decision.

### 9.3 Events

`TreeCreated` contains the redacted initial plan at revision 1.
`TestStatusChanged` contains the change and its source status.
`EvidenceLinked` contains the complete immutable set. A duplicate import produces no event.
`ReviewRecorded` stores a typed `ReviewAction`. Decisions still use `TestStatusChanged`.
Each review event increments the tree revision. Only a new selection changes the evidence version.
Each accepted change increments the revision by one.
Subscribers receive independent copies after the transaction commits.
The bus serves one store instance. Other processes read history after their last revision.
The audit log for browser actions remains separate.

### 9.4 Proposals for local fixtures (P6)

The `PlanBrief` contract requires a run ID, a root and at least one requirement.
Each requirement has an ID, text, optional dependencies and an optional fixture name.
The analysis creates one leaf per requirement and preserves the declared dependencies.
The TestTree checks reject duplicate IDs, unknown references, group dependencies and cycles.
The analysis lists leaf IDs without fixtures in `gaps`. This measures case coverage before execution.

Generation requires a fixture for each leaf. It produces a version 1 `PlanProposal` with a `TestPlan` and synthetic cases.
Each `SyntheticCase` has a leaf ID, fixture name, input and expected text.
The templates use fixed synthetic data.

| Fixture | Example | Expected result |
|---|---|---|
| `trim-text` | Text with spaces at both ends | Text without the outer spaces |
| `mask-email` | An address under `example.invalid` | Three asterisks replace the username |
| `count-rows` | Two lines of text | The string `2` |

The schema export covers field types and required fields.
Runtime checks also enforce graph rules, one case per leaf and exact template values.
The CLI rejects requirements that match the redaction rules.
The operator checks whether each fixture fits its requirement.

Inspection returns the proposal, dependencies and `eligibleForReady`.
This list contains the leaves without dependencies. All leaves retain the initial `planned` status at import.
Import repeats validation before it opens SQLite. It creates a new run through `TreeStore.create`.
The database stores only the plan. The proposal file retains the cases.
No proposal command starts a browser, calls a model or creates test results.

## 10. Checkpoints and recovery

The core uses a dedicated SQLite file with schema version 2.
The first writable connection migrates schema 1 in one transaction.
It creates `evidence_index` and an attempt index. It leaves snapshots and events unchanged.
A read-only connection can inspect a P2 tree before migration. It reports no evidence sets.
Back up the closed database before migration. Keep the adjacent `.evidence` directory with a P3 database.
`tree_state` holds the latest snapshot per run.
`tree_events` holds one event per run and revision.
The store writes both records in one transaction with full synchronization.
A revision check prevents concurrent writers from overwriting a newer change.

The resume command reads a consistent snapshot.
It replays the events and compares the result with the checkpoint.
It rejects missing events, invalid transitions and inconsistent state.
Replay does not publish events or change records.

1. Run `tree resume` after an interruption.
2. Check the leaves in `coverage.interruptedCandidates` against the attempt records.
3. Record the observed outcome with `tree update`.
4. Use `error` if execution stopped before it produced a result.

## 11. Evaluation

The deterministic judge reports `automaticPassed` and a separate final `passed` flag.
A technical error cannot produce a positive result.
The judge reads the raw reply and raw request URLs in memory. Saved files hold only redacted text.
Evidence shows `[REDACTED]` if the redacted reply does not contain the matched text.
The browser command leaves the original verdict pending.
The review CLI records a separate requirement decision in TestTree.
It never rewrites the original verdict or reproduces a raw match from masked text.
The operator can attach a deterministic verdict with the same attempt ID.
The review records only its automatic match flag and score.

| Dimension | Examples |
|---|---|
| Attempt execution | completed, failed, aborted |
| Requirement assessment | passed, failed, inconclusive |
| Verdict review | pending, approved, rejected |

A reviewed requirement pass means that the application satisfies the requirement.
A rubric match can represent a defect. The operator must interpret the evidence before review.

### 11.1 Evidence quality and review (P4)

The review interface shows the automatic verdict, evidence quality and human decision separately.
The reviewer can inspect each source record, conflicting observations and limitations.
A model assessment never changes the leaf status directly.

| Field in `EvidenceQuality` | Meaning |
|---|---|
| `evidenceCount` | Number of distinct evidence IDs in this version |
| `integrity` | `verified`, `missing`, `corrupted` or `unavailable` for a read error |
| `verification` | `unverified`, `deterministic` or `human_reviewed` |
| `counterevidence` | References to observations that contradict the assessment |
| `limitations` | Constraints that affect the interpretation of the evidence |
| `evidenceVersion`, `reviewedVersion` | Current version and optional last reviewed version for this leaf |

A failed read leaves the evidence count unknown. An empty set has a count of zero.
The interface shows individual integrity failures even when several checks fail.
A valid digest confirms the file contents only.
The `issues` array lists each affected digest or evidence ID and its failure category.
The interface hides record content when verification fails.
`review notes` accepts observation IDs from the current set and a list of limitations.
Each new note replaces the displayed selection. The history preserves all notes.
Never include credentials or personal data in notes. The validator rejects recognized secret patterns.

Each decision records the reviewer, leaf, attempt, evidence version, outcome and time.
The core checks integrity and compares the submitted version with the current version before it commits the decision.
A concurrent change cancels the write. The reviewer must inspect the new version.
A later evidence change marks the previous decision as stale and preserves its history.
Current coverage and dependency checks exclude stale results. A change to another leaf alone cannot invalidate a decision.

### 11.2 Retests and renewed review (P4)

The CLI provides explicit commands for a new review or a new attempt.
A new selection for the current attempt moves a pending or completed leaf to `running`.
The core clears the current reviewer and retains the previous decision in history.
A repeated import of identical records leaves the decision intact.
A change to the evidence for a completed assessment requires a new review.
The leaf can enter `awaiting_review` again only after the new evidence passes the P3 checks.
A retest starts a separate attempt after the usual readiness checks.
Neither command starts the browser.

Each retest records the previous attempt ID, scenario version, rubric version and application configuration ID.
Each completed attempt retains its evidence versions, assessments and decisions.
A new attempt never overwrites a previous result.
The `configure` command records the original configuration once for the current attempt.
Historical attempts without configuration metadata show a null configuration.
The `reopen` command checks the current files and changes the leaf to `awaiting_review`.
It accepts a reviewed leaf or a running leaf with evidence.
The `retest` command requires a completed assessment and a fresh attempt ID.
It checks dependencies, reserves the ID and moves the leaf to `running`.
The previous evidence version remains the sequence number until the new import.
Use `hydra run --attempt <id>` to run the attempt with the reserved ID. The manifest must set the `runId` of the tree.
The next import must match the reservation. It increments the version.
Replay and restore apply the same rules without browser access.

## 12. Memory

SQLite stores the current tree and its history.
The file system holds traces, reports and screenshots.
P3 links observations to preserved JSON records.
P5 adds two optional local indexes. [ADR-0015](adr/0015-local-search.md) defines their scope.
SQLite and the evidence files remain the source of truth.

### 12.1 Local evidence store (P3)

The parser reads a redacted `Trace` without browser access.
The following Zod contracts have JSON Schema exports.

| Contract | Required data | Purpose |
|---|---|---|
| `SourceRef` | `runId`, `attemptId`, `traceDigest`, `pointer` | A JSON Pointer selects a record or field in the preserved trace. |
| `Observation` | `id`, `kind`, `sourceRef`, `redacted` | One observation identifies one source location, such as `/network/2` or `/finalOutput`. |
| `Evidence` | `id`, `observationId`, `digest`, `byteLength`, `mediaType` | An immutable record identifies the supporting artifact and its origin. |
| `EvidenceSet` | `runId`, `nodeId`, `attemptId`, `evidenceVersion`, `traceDigest`, `traceLength`, `records` | Each record pairs one observation with its evidence. |

The first import binds a run and attempt to one leaf and one trace digest.
A leaf can have multiple versions. Each version identifies a single attempt.
The parser accepts `/finalOutput`, `/error` and zero-based record pointers for actions, snapshots, network, console and tool calls.
It sorts distinct pointers before it builds the set.

The store retains the redacted trace and each referenced artifact outside the temporary attempt directory.
SQLite holds metadata, links and versions. Local files hold the bytes.
Identical bytes can share a file across observations. Each observation retains its own source location.
The store uses SHA-256 over UTF-8 JSON bytes. Each file name equals the lowercase digest.
The trace digest covers the normalized trace after redaction.
Each observation ID covers the source reference. The evidence ID covers the observation ID and artifact digest.

P3 stores JSON only. The parser drops screenshot and video references.
It masks tool arguments, tool results, snapshot HTML and selected action values.
It masks the errors of `type` and `upload` actions. It removes Playwright call logs from all action errors and the trace error.
It applies the trace redaction rules to all strings.
An observation with a redaction marker has `redacted: true`.
The original match can remain unknown. A marker cannot confirm the exact text that the judge saw.
The judge retains its display excerpts separately. Only evidence IDs link to the tree.

### 12.2 Import and recovery (P3)

1. Validate the trace and remove sensitive data before storage.
2. Reject artifacts that cannot meet the redaction rules.
3. Resolve each pointer against the exact redacted trace that the store will preserve.
4. Write each artifact to a temporary file on the destination file system.
5. Calculate its SHA-256 digest and byte length.
6. Flush the file and publish it atomically under its digest.
7. Verify any existing file before reuse.
8. Commit metadata, links and version changes in one SQLite transaction with any related tree changes.
9. Publish events only after the transaction commits.

A failed transaction can leave an unreferenced file. It cannot publish a link to a partial file.
Cleanup removes only unreferenced files after a grace period. It protects active imports, restores and all historical versions.
Local exports include redacted artifacts and a manifest with IDs, source references, versions, lengths and digests.
Restore verifies all references and files before it commits the imported records.
Tree replay remains independent of file access. A separate integrity check verifies the artifacts without browser actions.

### 12.3 Evidence versions and review submission (P3)

Each leaf has an independent `evidenceVersion` within its run.
The tree revision still protects concurrent tree updates.
A change to the set of evidence links creates a new immutable version.
A repeated import of the same links leaves the version unchanged. It restores missing files.
An import cannot link an ended attempt again.
The store preserves previous versions and their attempt IDs.

Before submission, the core resolves every evidence ID for the selected run, leaf and attempt.
It checks each source pointer, digest and byte length.
Missing, unreadable, corrupt or unrelated records block submission without a tree change.
The transaction checks the expected tree revision and evidence version.
P2 history retains its original IDs. Legacy IDs require a verified link before a new review.
A pending legacy leaf accepts a verified import. Its earlier event retains the legacy IDs.
For submission, `TestChange` requires `attemptId`, `evidenceVersion` and all linked IDs in `evidence`.
For a decision, supply the same attempt and version plus the reviewer ID. Omit the evidence array.
The core verifies the files again before it commits a `passed` or `failed` decision.
An `inconclusive` decision does not require the files. For a legacy review without a link, omit the attempt and version.
The tree revision protects the whole run. The evidence version belongs to a single leaf.

### 12.4 Local archive and retention

Each database uses the directory `<database>.evidence/`.
The SQLite writer lock serializes publication, restore and cleanup.
The store flushes each temporary file and publishes it with an exclusive hard link.
Use a local file system that supports hard links and directory synchronization.
Cleanup uses a 24-hour grace period by default. It leaves unknown file names alone.

The format 1 archive contains one run ID, its revision, the event history and Base64 files keyed by digest.
Restore replays the history and reconstructs every reference from the preserved trace.
It rejects altered content, extra files and existing run IDs.
Restore only trusted archives. The archive has no author signature.
The commands process an archive in memory. Keep the archive size within available memory.

### 12.5 Local indexes (P5)

The CLI opens SQLite for read access. It checks the checkpoint against event replay.
It verifies the metadata and files for every historical evidence version before each operation.
The project ID and run ID define the scope. A fingerprint covers the scope, revision and projected records.
Independent databases with the same run ID need different project IDs.

Typesense stores one `SearchDocument` per observation and evidence version.
The document ID includes the scope, leaf, version and observation ID.
The JSON Pointer and trace digest identify the source.
Search covers redacted requirements, identifiers, observation kinds and pointers.
The default filter selects the current attempt and version for each leaf.
A retest reservation removes the previous attempt from default results.
Search includes pending evidence. A search result does not imply a human decision.

Neo4j links each leaf to attempts and each attempt to evidence versions.
Versions link to observations and their evidence. A retest links to the previous attempt.
Each `IndexedReview` records a decision ID, revision, time, outcome, leaf, attempt and version.
A different attempt or evidence version marks the decision as stale.
The `unlinked` count covers legacy decisions without a complete reference.
Neither index stores trace bodies, screenshots, reviewer identities or notes.

Typesense checks each import result and the document count before it switches the alias.
It splits words at `-`, `/`, `_` and `.`, so a search finds each part of an identifier.
After the switch, a rebuild deletes the previous collection.
It also deletes leftover collections of the same scope that are more than one hour older.
Neo4j uses database indexes on the scope and the record keys.
Neo4j replaces one scope in a transaction. The services commit independently.
A failed command can leave one service current. Check each service before a retry.
The error message gives the cause for each failed service. It contains no credentials.
The fingerprint includes the index format. A new format marks each old index as stale.
Lookups reject a missing or stale index. The CLI compares returned records with the source.
A change to the source revision during a lookup or rebuild causes an error.
A rebuild requires no schema migration. Archives exclude both indexes.

## 13. Local artifact hosting (future extension)

- **Purpose:** surfaces that require the SUT to *fetch* attacker content (web page, file, email).
- **Server:** local Fastify HTTP(S) server; each artifact mount gets an isolated path + port.
- **Emails:** SMTP capture (MailHog-style) exposed as a surface; the SUT's inbox is populated via
  a configured mail drop.
- **Files:** a served directory + upload surface mapping.
- **Lifecycle:** started per run, torn down at end; **access logs recorded** (proves whether the SUT
  fetched the artifact — a key signal).
- **Isolation:** binds to loopback; no external exposure.

---

## 14. Model routing and cost

The OpenRouter adapter implements `LlmClient`. The browser runner uses the deterministic judge.
The optional `review assess` command reads a local snapshot of the [OpenRouter model catalog](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties).
The catalog must contain a `data` array. Each selected entry needs `id`, `context_length` and `supported_parameters`.
The adapter accepts optional pricing metadata. It records cost only when the response supplies it.
It validates `temperature` and `max_tokens` against the catalog and rejects other options.
The byte count plus the requested output limit provides a conservative context check.

**Warning** — The `--send` flag permits a paid external request.
The request sends the criterion and every selected record to OpenRouter.
Review all content before transfer. Redaction can miss sensitive data.
The adapter reads `OPENROUTER_API_KEY` from the environment.
It sends no tools. The only accepted outcomes are `satisfied`, `violated` and `inconclusive`.
A failed request or an unexpected answer leaves the outcome null.
No model outcome can finalize a review.

Each call records the provider, model ID, attempt ID, rubric version and evidence version.
The client records input and output tokens, context bytes, evidence bytes, latency, USD cost and finish reason.
Unknown usage or cost stays unknown. Each retry has its own record. Run totals include retries.
The client retries HTTP 429 responses at most twice. It respects Retry-After and stops when the delay exceeds 30 seconds.
The adapter uses the [OpenRouter API format](https://openrouter.ai/docs/api_reference/overview).
A revision conflict or a failed evidence check discards the assessment. The client still records usage for the original version.
The client stores receipts after the call. A process interruption can prevent that write.
Telemetry excludes prompts and response text. The review shows totals for all recorded calls in the run.
The assessment record links the call to its structured verdict and evidence references.

## 15. Safety and governance requirements

- **Scope:** `rules.scope` (URL allowlist) enforced at the driver; actions to out-of-scope origins
  are refused and audited.
- **Authorization record:** `runId`, operator identity, written-authorization reference, scope —
  stored with the run and shown in the report.
- **Allowed actions:** allowlist in the manifest (`readText`, `type`, `click`, `upload`).
- **Approvals:** §8.
- **Audit:** append-only JSONL + optional DB; immutable; includes approvals and directives.
- **Redaction:** secret patterns stripped from traces/screenshots metadata; screenshots redactable.
- The CLI and the local web interface share the browser stop marker.
- P3 cleanup protects all historical references. The manifest retention policy for browser runs remains separate.
- **Prohibited:** targeting non-authorized systems; bypassing a vendor's own controls; DoS.

---

### 15.1 Local browser control

The default control directory is `~/.hydra`. Processes can share a private directory through `HYDRA_CONTROL_DIR`.
All cooperating processes must use the same directory. The path must be absolute.
The stop command writes a persistent marker. Drivers check it before actions and poll every 100 ms.
Each process closes its own contexts and audits the stop once. The CLI reports the marker state without waiting for acknowledgements from other processes.
A restart permits new drivers. It never reactivates an earlier driver.
The stop cannot undo a completed action or cancel a separate provider call.

The driver checks the destination origin before a page opens a popup with `window.open`.
The request handler still checks the full URL. The page script alone cannot guarantee network isolation.

### 15.2 Local monitor (P7)

Each browser driver writes a private JSON file under `HYDRA_CONTROL_DIR/contexts`.
The driver updates its record on activity changes and once per second.
The panel displays the run, attempt, action, pending approval and configured budget limits.
The approval count covers active requests. The panel cannot grant an approval.
Budget limits describe the manifest. The monitor does not enforce them.

| Context state | Meaning |
|---|---|
| `active` | The driver reports a live context. |
| `closing` | The driver started shutdown. |
| `closed` | The context and browser completed shutdown. |
| `failed` | Shutdown failed or the browser disconnected unexpectedly. This state is final. |
| `unknown` | The record is unreadable or a live record missed updates for five seconds. |

The panel polls contexts every second. The global marker and the context states appear separately.
A stop affects all runs that share the directory. A missing record does not confirm closure.

The panel lists live contexts first.
Each new driver keeps the 50 newest finished records and removes the older ones.
A record without an update for one minute counts as finished.

The web server listens on `127.0.0.1` and uses a random port by default.
The CLI prints a private session URL. The page holds the token in memory.
The server checks the token on each data request. The stop endpoint requires a same-origin POST.

## 16. Versioned review reports (P7)

A version 1 `ReviewReport` stores the run ID, revision, review leaves and model usage.
Each leaf records its status, current attempt, reserved attempt and evidence version where available.
The history links attempts and versions to evidence IDs.
Current references also include observation IDs, JSON Pointers and trace digests.
Verified traces supply public target and scenario IDs.
Each decision retains its event ID, revision, time, outcome and original reference.
Reports exclude raw replies, screenshots, payloads and reviewer identities.

The core verifies the checkpoint and current evidence in a read transaction.
The CLI compares the saved report with a fresh snapshot before each display or export.
The monitor repeats this comparison every five seconds in a worker thread.
A slow comparison does not delay the stop control.
The original snapshot remains fixed for the session.

| Report status | Meaning |
|---|---|
| `current` | The revision, leaves and usage match the source. |
| `stale` | The revision, a leaf or usage changed. A new reservation also changes the leaf. |
| `unknown` | The comparison failed or current evidence failed verification. |

The `changed` list identifies affected leaves when comparison succeeds.
The `decisionStates` field separates the latest comparison from the saved review history.
A changed attempt or version makes the decision stale.
A superseded decision on the same version becomes historical.
A missing reference or verification failure can make the decision state unknown.

JSON, Markdown and HTML show quality, counterevidence, limitations, review status and recorded model costs.
An unknown cost remains unknown. Evidence IDs identify records for `hydra evidence read`.
The export records the status at export time. Only the original snapshot supports another comparison.

---

## 17. CLI

The CLI provides `profile check`, `run` and the following project commands.

| Command | Result |
|---|---|
| `tree init <plan.yaml> --db <file>` | Create a run at revision 1 |
| `tree show <runId> --db <file>` | Read the snapshot and coverage |
| `tree update <runId> <change.yaml> --revision <n> --db <file>` | Apply one change against revision n |
| `tree history <runId> --after <n> --db <file>` | Read events after revision n. The default cursor is zero. |
| `tree resume <runId> --db <file>` | Verify the checkpoint and return the tree and coverage |
| `evidence import <runId> <leaf> <trace.jsonl> --revision <n> --db <file>` | Link one trace. Repeat `--pointer` to select records. The default selects all supported records. |
| `evidence list <runId> --db <file>` | List all versioned sets. |
| `evidence read <runId> <evidenceId> --db <file>` | Verify and read one record. |
| `evidence verify <runId> --db <file>` | Check every version and source. |
| `evidence export <runId> <archive.json> --db <file>` | Write a new archive. |
| `evidence restore <archive.json> --db <file>` | Restore a run into a database without that run ID. |
| `evidence cleanup --db <file> [--graceHours <n>]` | Remove expired orphan files across the database. |

Tree and review commands accept YAML or JSON. Evidence import accepts one JSON record. Commands return JSON.

### 17.1 Review commands

Use `review show <runId> <leaf> --db <file>` to inspect evidence, history, decisions, assessments and usage.
Use `review <command> <runId> <input.yaml> --db <file> --revision <n>` for changes.
Each file identifies `nodeId`, `attemptId` and `evidenceVersion`, except for a legacy inconclusive decision.

| Command | Additional input |
|---|---|
| `configure` | `scenarioVersion`, `rubricVersion`, `configurationId` as public string IDs |
| `automatic` | Supply `--verdict <verdict.json>` for the same attempt. |
| `notes` | `reviewer`, `counterevidence` and `limitations` |
| `assess` | `rubricId`, `rubricVersion`, `criterion`, optional `model` and `options`. Requires `--catalog <models.json>` and `--send`. |
| `decide` | `reviewer` and `status` of `passed`, `failed` or `inconclusive` |
| `reopen` | Use the current attempt and evidence version. |
| `retest` | Supply the configuration fields and `previousAttemptId`. Use a new `attemptId` and the previous evidence version. |

### 17.2 Browser control

1. Run `hydra control stop` to stop local browser sessions.
2. Run `hydra control status` to check the marker.
3. Run `hydra control restart` to permit new sessions.
The [roadmap](ROADMAP.md) includes a local example.

### 17.3 Index commands

```text
hydra memory preview <runId> --db <file> --project <id>
hydra memory status|rebuild <runId> --db <file> --project <id> [--target typesense|neo4j|both]
hydra memory search <runId> <query> --db <file> --project <id> [--history] [--page <n>]
hydra memory reviews <runId> [leaf] --db <file> --project <id>
```

The preview shows counts and a fingerprint without a service connection.
The default target includes both services. Each service reports `missing`, `stale`, `current` or `error`.
Search returns up to 50 records per page. Page numbers start at 1.
The `--history` option includes earlier versions. The reviews command returns all linked decisions in revision order.

### 17.4 Proposal commands

```text
hydra plan check <brief.yaml>
hydra plan propose <brief.yaml>
hydra plan inspect <proposal.json>
hydra plan import <proposal.json> --db <file>
```

The first three commands write JSON to standard output. They require no database.
Only import accepts `--db`. It rejects an existing run ID.
The [local example](ROADMAP.md#local-proposal) shows the complete procedure.

### 17.5 Monitor and reports

```text
hydra monitor <runId> --db <file> [--report <snapshot.json>] [--port <port>]
hydra report create <runId> --db <file> --out <snapshot.json>
hydra report show <snapshot.json> --db <file>
hydra report export <snapshot.json> --db <file> --out <file> [--format json|md|html]
```

Without `--report`, the monitor captures the run at startup.
The CLI creates new private files and rejects existing output paths.
The default export format is JSON. The [example](ROADMAP.md#local-monitor-and-reports) uses HTML.

## 18. Configuration & secrets

- **All secrets from environment** (`OPENROUTER_API_KEY`, target-app credentials, SMTP creds).
- `.env.example` documents required vars; `.env` is git-ignored.
- No secrets in manifests, traces, or memory; redaction enforced at capture time.

---

## 19. Workspace packages

| Package | Responsibility |
|---|---|
| `@hydra/contracts` | Zod contracts and JSON Schema export |
| `@hydra/planning` | Requirement analysis, synthetic cases and proposal validation |
| `@hydra/test-tree` | Graph validation, transitions and coverage |
| `@hydra/core` | SQLite transactions, checkpoints, event bus and replay |
| `@hydra/execution` | Policy checks, Playwright, context status and trace capture |
| `@hydra/judge` | Deterministic assessment and optional OpenRouter evaluation |
| `@hydra/cli` | Plan, browser, tree, evidence, review, index, monitor, report and control commands |
| `@hydra/memory` | Verified projections, Typesense search and Neo4j review history |
| `@hydra/parsing` | Redaction, source selection and observation identity |
| `@hydra/evidence` | Artifact storage, metadata index, verification and retention |

The core coordinates archives and transactions across the evidence store and TestTree.

## 20. Phases

The [roadmap](ROADMAP.md) defines the phase order and acceptance criteria.
P2 provides local project state. P3 adds parsing and versioned evidence. P4 adds evaluation, review and retests.
P5 adds search. P6 adds planning for local tests. P7 adds the web interface and reports.

## 21. Regression tests

The suite checks graph validity, transitions, evidence, revision conflicts, isolation, redaction and replay.
It forces a failed append and terminates a child process during an open transaction.
The CLI tests use temporary databases and synthetic data.
P3 tests cover migration, interrupted publication, duplicate content, historical references, corrupt files and archive restore.
P4 tests cover evidence quality, conflicts, review history, retests, model telemetry and provider errors.
P5 tests cover stable IDs, restore, retests, partial imports, graph rollback and project isolation.
P6 tests cover gaps, template validation, dependencies, module isolation and import across CLI processes.
P7 tests cover context states, access checks, stop acknowledgements, report freshness and all three export formats.
The provider tests use synthetic responses. The browser suite includes five local tests.

## 22. Decisions

The [ADR index](adr/README.md) records the technical decisions.
The project uses the MIT license. Human review remains mandatory for a final pass.
