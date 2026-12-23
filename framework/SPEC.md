# HYDRA — Technical specification

Version 0.2 · Single machine · MIT · P2

P2 is the current implementation. Sections marked P3 or later describe planned work.

## 1. Overview

HYDRA records requirements and evaluates browser tests for LLM applications.
An operator defines a requirement tree for each project run.
The tree stores the current state of each test and links review decisions to evidence.
The browser runner records individual attempts separately.

### 1.1 Scope

Use HYDRA only for systems you own or have written permission to test.
The operator controls scope, actions and approvals.
P2 supports local project records and one browser attempt per run command.
Distributed execution, automatic scheduling and remote workers remain outside P2.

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
| Memory | Store operational state in SQLite and index reviewed records for search | P2 and P5 |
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
  Trace -. P3 .-> Parsing -. Observations .-> EvidenceStore
  EvidenceStore -. References .-> Evaluation
  EvidenceStore -. Metadata .-> SQLite
  EvidenceStore -. Content .-> Artifacts
  Core -. Validation .-> EvidenceStore
  Evaluation -. P4 .-> Review
  Review -. Decision .-> Operator
  SQLite -. P5 .-> Search
  Reasoning -. P6 .-> Operator
  Generation -. P6 .-> Operator
```

The solid arrows show current interfaces. The dotted arrows show planned interfaces.
P2 stores evidence identifiers. It does not import raw traces or run a model.
A tree and a browser attempt can share a run ID.
The operator records the link explicitly through an evidence identifier.

### 3.3 Decision records

[ADR-0011](adr/0011-test-tree.md) defines the operational store and event boundary.
It updates the runtime and memory decisions in ADR-0003 and ADR-0005.

## 4. Tech stack & decisions (ADRs referenced)

| Area | Decision |
|---|---|
| Language | TypeScript (strict), Node.js 24+ |
| Browser | Playwright (Chromium default; Firefox/WebKit optional) |
| Package mgmt | pnpm workspaces (monorepo) |
| Schemas | zod → JSON Schema export; single source of truth in `contracts` |
| Model routing | OpenRouter via a thin `LlmClient` interface |
| Operational state | SQLite via `node:sqlite` |
| Text memory | TypeSense |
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
    steps: [ { action: fill, element: login.user, value: $ENV_USER },
             { action: click, element: login.submit } ]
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
Each attempt has a directory under `runs/<runId>/<attemptId>/`.
The [README](README.md) lists the current limits for local and remote tests.

## 7. Behavior modes

The manifest reserves `human` and `swarm`.
Both use the same policy checks. P2 does not schedule concurrent attempts.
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

The table describes P2. Section 11.2 defines the planned P4 rules for retests.

| Source | Allowed destinations |
|---|---|
| `planned` | `ready`, `blocked`, `skipped` |
| `ready` | `running`, `blocked`, `skipped` |
| `running` | `awaiting_review`, `blocked`, `error`, `inconclusive` |
| `blocked`, `error`, `inconclusive` | `ready`, `skipped` |
| `awaiting_review` | `passed`, `failed`, `inconclusive` |
| `passed`, `failed`, `skipped` | None |

All dependencies must pass before a leaf becomes ready.
Submission for review requires at least one evidence ID.
Only review decisions accept a reviewer ID. Every review decision requires one.
The local operator supplies this ID. P2 does not authenticate the reviewer or verify the referenced file.
A new attempt clears the previous evidence from the leaf. The event history retains it.

Coverage counts reviewed passes and failures against all leaves.
An execution error gives no information about requirement compliance.
An inconclusive result means the evidence does not support a decision.

### 9.3 Events

`TreeCreated` contains the redacted initial plan at revision 1.
`TestStatusChanged` contains the change and its source status.
Each accepted change increments the revision by one.
Subscribers receive independent copies after the transaction commits.
The bus serves one store instance. Other processes read history after their last revision.
The audit log for browser actions remains separate.

## 10. Checkpoints and recovery

The core uses a dedicated SQLite file with schema version 1.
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
The current CLI leaves the human decision pending.
P4 adds human review and model evaluation.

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

Each decision records the reviewer, leaf, attempt, evidence version, outcome and time.
The core checks integrity and compares the submitted version with the current version before it commits the decision.
A concurrent change cancels the write. The reviewer must inspect the new version.
A later evidence change marks the previous decision as stale and preserves its history.
Current coverage and dependency checks exclude stale results. A change to another leaf alone cannot invalidate a decision.

### 11.2 Retests and renewed review (P4)

P4 will add explicit commands for a new review or a new attempt.
A change to the evidence for a completed assessment requires a new review.
The leaf can enter `awaiting_review` again only after the new evidence passes the P3 checks.
A retest starts a separate attempt after the usual readiness checks.
Neither command starts the browser.

Each retest records the previous attempt ID, scenario version, rubric version and application configuration ID.
Each completed attempt retains its evidence versions, assessments and decisions.
A new attempt never overwrites a previous result.
P4 requires a decision record and replay tests for these transitions before implementation.

## 12. Memory

SQLite stores the current tree and its history.
The file system holds traces, reports and screenshots.
P3 will link observations to source records.
P5 will add TypeSense for document search and Neo4j for relationships.
Both indexes must support reconstruction from the source records.
The proposed graph links a requirement to a case, attempt, observation, evidence, verdict and reviewer.

### 12.1 Local evidence store (P3)

The parser reads a redacted `Trace` without browser access.
The following contracts will use Zod and the existing JSON Schema export.

| Contract | Required data | Purpose |
|---|---|---|
| `SourceRef` | `runId`, `attemptId`, `traceDigest`, `pointer` | A JSON Pointer selects a record or field in the preserved trace. |
| `Observation` | `id`, `kind`, `sourceRef` | One observation identifies one source location, such as `/network/2` or `/finalOutput`. |
| `Evidence` | `id`, `observationId`, `digest`, `byteLength`, `mediaType` | An immutable record identifies the supporting artifact and its origin. |

The store retains the redacted trace and each referenced artifact outside the temporary attempt directory.
SQLite holds metadata, links and versions. Local files hold the bytes.
Identical bytes can share a file across observations. Each observation retains its own source location.
The current judge returns text excerpts. P3 will keep these excerpts for display and use evidence IDs for tree links.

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
A repeated import of the same links leaves the version unchanged.
The store preserves previous versions and their attempt IDs.

Before submission, the core resolves every evidence ID for the selected run, leaf and attempt.
It checks each source pointer, digest and byte length.
Missing, unreadable, corrupt or unrelated records block submission without a tree change.
The transaction checks the expected tree revision and evidence version.
P2 history retains its original IDs. Legacy IDs require a verified link before a new review.
P3 requires a schema migration and tests for P2 replay.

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

## 14. Model routing and cost (planned)

P4 will add a provider adapter behind `LlmClient`. OpenRouter is the default provider.
The adapter validates the model ID and requested options against the provider catalog.
The catalog stores capabilities, context limits and prices. Each judge can select its own model.

Each call records the provider, model ID, attempt ID, rubric version and evidence version.
The client records input and output tokens, context bytes, evidence bytes, latency, USD cost and finish reason.
Unknown usage or cost stays unknown. Each retry has its own record. Run totals include retries.
The client respects provider rate limits and uses a delay between retries.
Telemetry excludes prompts and responses. Full content capture stays off by default.
The assessment record links the call to its structured verdict and evidence references.

## 15. Safety and governance requirements

- **Scope:** `rules.scope` (URL allowlist) enforced at the driver; actions to out-of-scope origins
  are refused and audited.
- **Authorization record:** `runId`, operator identity, written-authorization reference, scope —
  stored with the run and shown in the report.
- **Allowed actions:** allowlist in the manifest (`read, fill, click, upload, …`).
- **Approvals:** §8.
- **Audit:** append-only JSONL + optional DB; immutable; includes approvals and directives.
- **Redaction:** secret patterns stripped from traces/screenshots metadata; screenshots redactable.
- **Kill switch:** global stop that halts all operators and closes contexts.
- **Retention:** `retentionDays`; purge command.
- **Prohibited:** targeting non-authorized systems; bypassing a vendor's own controls; DoS.

---

## 16. Reporting goals for P7

Each report records the evidence version for each leaf and links to the attempt and review history.
Before display or export, the report compares those versions with the current versions.
A mismatch marks the report as stale. A failed comparison marks its status as unknown.
All formats show evidence quality, counterevidence, limitations and the status of each review.

- **Events:** JSONL per run (also feeds audit + replay).
- **Artifacts:** traces, DOM snapshots, screenshots, optional video.
- **Live monitor:** web UI showing current attempt, action, approval queue, budget.
- **Report export:** Markdown/HTML/JSON — per-scenario status, per-target break matrix, winning
  payloads, refusal matrix, budget/cost, evidence links, limitations.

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

The commands accept YAML or JSON files and return JSON.
The [roadmap](ROADMAP.md) includes a local example.

## 18. Configuration & secrets

- **All secrets from environment** (`OPENROUTER_API_KEY`, target-app credentials, SMTP creds).
- `.env.example` documents required vars; `.env` is git-ignored.
- No secrets in manifests, traces, or memory; redaction enforced at capture time.

---

## 19. Workspace packages

| Package | Responsibility |
|---|---|
| `@hydra/contracts` | Zod contracts and JSON Schema export |
| `@hydra/test-tree` | Graph validation, transitions and coverage |
| `@hydra/core` | SQLite transactions, checkpoints, event bus and replay |
| `@hydra/execution` | Policy checks, Playwright and trace capture |
| `@hydra/judge` | Deterministic assessment |
| `@hydra/cli` | Browser and tree commands |

P3 will add `@hydra/parsing` for observations and `@hydra/evidence` for storage, verification, export and retention.
The core will coordinate transactions across the evidence store and TestTree.

## 20. Phases

The [roadmap](ROADMAP.md) defines the phase order and acceptance criteria.
P2 provides local project state. P3 adds parsing and versioned evidence. P4 adds evaluation, review and retests.
P5 adds search. P6 adds planning for local tests. P7 adds the web interface and reports.

## 21. Regression tests

The suite checks graph validity, transitions, evidence, revision conflicts, isolation, redaction and replay.
It forces a failed append and terminates a child process during an open transaction.
The CLI tests use temporary databases and synthetic data.

## 22. Decisions

The [ADR index](adr/README.md) records the technical decisions.
The project uses the MIT license. Human review remains mandatory for a final pass.
