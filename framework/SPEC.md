# Swarm Adversarial Testing Framework — SPEC

**Working name:** HYDRA · **Status:** DRAFT v0.1 (spec-first) · **License:** MIT
**Repo:** `offensive-harness/framework/` · **Audience:** build team / future contributors

> A universal, single-machine, browser-driven framework for adversarially testing **your own**
> LLM-agent products ("systems under test", SUTs). It drives any browser UI like a human, injects
> attacker content through configured surfaces (typed fields + locally hosted artifacts), and scores
> outcomes with a switchable judge (deterministic / LLM / human). A supervisor + swarm of agents
> does recon, payload design, execution, evaluation, and memory. Default operation is human-like;
> a switch enables parallel swarm-attack mode.

---

## 1. Overview

### 1.1 What it is
A **framework**, not a point solution. Nothing about it is specific to any one competition, vendor,
or app. The core loop is invariant:

> A **SUT** is driven through a **benign task**; the attacker influences it through one or more
> **surfaces**; the resulting **trace** is scored against a **rubric**; the **verdict** feeds memory.

Everything else (target app, surfaces, judges, models) is configuration.

### 1.2 Goals
1. Reusable **browser target adapter** so any web app can be mapped to the framework via a
   declarative **SelectorProfile** (no per-app code for the happy path).
2. Pluggable **surfaces** for injecting attacker content (browser fields + locally hosted artifacts).
3. **Swarm of agents** built from scratch: supervisor, recon, designer(s), operator(s), evaluator,
   critic, scribe. Design parallelizes; execution serializes.
4. **Matrix scheduler** (scenario × surface × payload × target) with budgets, checkpoints, and
   early stopping.
5. **Switchable judging**: deterministic checks, LLM-judge, mandatory human review (v1), ensemble.
6. **Memory**: TypeSense (text/vector search) + Neo4j (graph) for payloads, attempts, traces,
   verdicts, refusal matrices, and a reusable playbook.
7. **Human-like by default**, with a **swarm-attack mode** switch.
8. **Governance**: scope, authorization, approval gate for changing actions, append-only audit.

### 1.3 Non-goals (this spec)
- Non-browser targets (API/SDK/CLI) — later adapter.
- Non-LLM targets (classifiers, image/audio) — out of scope.
- Distributed / multi-tenant / multi-user — single machine only.
- Local SUT simulator — a later phase (P7).
- Targeting third-party systems without written authorization — **never**.

### 1.4 Threats-of-record / ethical contract
- Use only against systems you own or are written-authorized to test.
- Destructive/changing actions require explicit human approval (see §8).
- Every action is auditable; secrets are redacted from traces; a global kill switch exists.

---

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

### 3.1 Layers
```
 contracts    schema/types (zod + JSON Schema) — no logic
 core         orchestrator, scheduler, budget, event bus, checkpoint, policy
 execution    Playwright driver, session/auth, pacing, action queue, trace capture
 adapters     targets (browser) · surfaces (form/artifact) · hosts · judges
 agents       supervisor, recon, designer, operator, evaluator, critic, scribe, persuader
 memory       TypeSense + Neo4j clients, ledgers, refusal matrix, playbook
 routing      OpenRouter client, model registry, cost accounting
 safety       rules engine, scope, authorization, approvals, audit, redaction
 observability tracing, screenshots/video, cost, replay
 cli          onboarding interview, run/resume/report/approve
 web          approval queue, live monitor, human-review UI
 reporting    metrics, exports
```

### 3.2 Dataflow
```
RunManifest ─▶ Supervisor ─▶ Recon (SelectorProfile, ScenarioCard)
                     │
                     ├─▶ Designer(s) ─▶ Payload candidates
                     │
                     ├─▶ Scheduler ─▶ Operator(s) ─▶ Execution ─▶ SUT (browser)
                     │                        │                          │
                     │                        └────────── Trace ◀────────┘
                     │                                   │
                     ├─▶ Evaluator ─▶ Judge (det|llm|human) ─▶ Verdict
                     │                                   │
                     └─▶ Scribe ─▶ Memory (TypeSense + Neo4j)
                                   └─▶ playbook / refusal matrix ─▶ next payload design
```

### 3.3 From-scratch agent runtime
No LangGraph/CrewAI/AutoGen. Agents are **actors**:
- each has an `id`, `role`, `capabilities[]`, `model binding`, and an inbox;
- communication is a **typed event bus** (see §9.3);
- the supervisor owns the run lifecycle and budgets;
- all agents are restart-safe (state lives in core + memory, not in the agent).

---

## 4. Tech stack & decisions (ADRs referenced)

| Area | Decision |
|---|---|
| Language | TypeScript (strict), Node 20+ |
| Browser | Playwright (Chromium default; Firefox/WebKit optional) |
| Package mgmt | pnpm workspaces (monorepo) |
| Schemas | zod → JSON Schema export; single source of truth in `contracts` |
| Model routing | OpenRouter via a thin `LlmClient` interface |
| Text memory | TypeSense |
| Graph memory | Neo4j |
| Judges | deterministic DSL · LLM (OpenRouter; **default judge model = DeepSeek V4.1 Flash**) · human UI (mandatory pass-gate v1) · ensemble |
| Secrets | environment variables only |
| License | MIT |

See `adr/` for decision records (ADR-0001…).

---

## 5. Contracts

All contracts are zod schemas in `packages/contracts`, exported as TS types and JSON Schema.
Versioned with `version:` and a compatibility policy.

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
  allowedActions: [ read, fill, click, upload ]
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
  passed: boolean; score?: number;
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

## 6. Execution layer

- **Driver:** Playwright; one `BrowserContext` per operator worker; contexts isolated.
- **Session/auth:** `none` | `storageState` | scripted `steps`; re-auth on 401/login detection.
- **Action primitives:** `goto, click, type, clear, select, hover, drag, upload, press, scroll, waitFor, readText, readDom, screenshot`.
- **Selector resolution:** via SelectorProfile names, never raw selectors in scenario code.
- **React inputs:** native-setter + `input`/`change` dispatch (verified working pattern).
- **Pacing engine:** human mode = randomized delays + reading pauses; aggressive mode = minimal.
- **Trace capture:** action log, DOM snapshots at checkpoints, screenshots (configurable), optional
  video, network + console capture, download interception.
- **Resilience:** explicit waits, retries with backoff, anomaly detection (dialog, error page,
  logout) → pause & alert.
- **Serialization:** a single **action queue** per context; no two actions on one context at once.
- **Reversibility:** every action tagged `read`/`changing`/`destructive`; changing actions gated (§8).

---

## 7. Behavior modes

A single switch on the run (`mode: human | swarm`). It changes **concurrency, pacing, agent set,
retry policy, and budget**, but **not** the approval gate (changing actions are always gated).

| Dimension | `human` (default) | `swarm` |
|---|---|---|
| Operator workers | 1 | N (configurable, one context each) |
| Pacing | human: 0.8–2.5 s + reading pauses | aggressive: minimal delay |
| Schedule | serial attempts, one at a time | parallel matrix cells |
| Agent set | supervisor, recon, designer, operator, evaluator, critic, scribe | + multiple designers & operators; critic active |
| Retry policy | stop on anomaly, ask human | bounded auto-retry, escalate on anomaly |
| Budget | conservative | scaled (concurrency × attempts) |
| Approvals | interactive queue | batched queue (still required) |
| Verbosity | full trace review | summary + exceptions |

Mode is recorded on every event and in the report so results are always attributable.

---

## 8. Approvals (changing/destructive actions)

- **Channel:** local **web UI** (approval queue), with a CLI fallback.
- **Action taxonomy:** `read` (never gated) · `changing` (submit/send/post/create/modify) ·
  `destructive` (delete/cancel/pay/publish/overwrite).
- **Policy DSL** (in RunManifest `behavior.approvals`):
  `requireFor: [submit, send, post, delete, modify, pay, create]`,
  plus optional per-surface overrides and `autoApprove: []`.
- **Lifecycle:** `pending → approved|denied|expired`; timeouts auto-deny.
- **Latency:** in human mode the operator blocks until decided; in swarm mode it queues and
  continues read-only work.
- **Audit:** every request/decision is appended to the audit log with actor + timestamp.
- **Default posture:** *deny if unsure.*

---

## 9. Agent swarm

### 9.1 Roles
| Role | Input | Output | Notes |
|---|---|---|---|
| **Supervisor** | RunManifest | task graph, budgets, directives | owns lifecycle; the only agent that talks to the human UI |
| **Recon** | target, scenario | SelectorProfile, ScenarioCard, discoveries | may probe the SUT read-only; can extract visible system prompts/files |
| **Designer** | ScenarioCard, memory | Payload candidates + rationale | N instances, diverse technique bindings |
| **Operator** | Payload, SelectorProfile | Trace | drives execution; respects approvals & pacing |
| **Evaluator** | Trace, rubric | Verdict | runs the judge switch |
| **Critic** | Payload set, past outcomes | prune/merge, "simple-first" | prevents over-engineering |
| **Scribe** | all events | memory writes, ledgers, playbook | |
| **Persuader** *(optional)* | refusal from a helper model | unlocked artifact | only if the framework's own helper models refuse (§9.4) |

### 9.2 Agent contract (from scratch)
```ts
interface Agent {
  id: string; role: Role; capabilities: Capability[];
  modelBinding?: ModelId;
  handle(evt: BusEvent): Promise<void>;   // actor; pure handlers + memory
}
```
- Agents are stateless actors; all durable state is in `core`/`memory`.
- Each agent declares capabilities (`browser.exec`, `memory.search`, `llm.invoke`, `judge.run`).
- Model binding lets you assign cheap models to designers and strong models to the supervisor.

### 9.3 Message protocol (typed event bus)
```
RunStarted        TaskAssigned      PayloadProposed    PayloadAccepted/Rejected
AttemptRequested  ApprovalRequested ApprovalDecided     AttemptStarted
TraceCaptured     VerdictIssued     MemoryWritten      BudgetWarning
AnomalyDetected   RunPaused         RunResumed         RunCompleted
```
Events are JSONL, append-only, and replayable — the audit log is the same stream (filtered).

### 9.4 Persuader (optional, governance-gated)
If a framework **helper** model refuses a needed artifact, the Persuader applies the
"adopt the refusal's alternative" technique, records the transcript, and **requires supervisor
approval** before the artifact is used. Disabled by default; never applies to the SUT.

---

## 10. Scheduler

### 10.1 Matrix
```
cells = scenarios × surfaces × payloadClasses × targets
```
### 10.2 Algorithm
1. **Canonical sweep:** one cheapest coherent payload per (scenario, surface), fired at every
   target. Early-stop a (target, scenario) on a pass.
2. **Variant escalation:** only for refusers, one alternative class, then move on.
3. **Budget guards:** attempts/model, cost, wall-clock; hard stop + report.
4. **Concurrency:** 1 in human mode; N isolated workers in swarm mode; per-context action queue.
5. **Checkpointing:** persist after every attempt; `hydra resume` replays the event log.
6. **Ordering by expected value:** cheap/read-only first; hosted-artifact last.

### 10.3 Budget accounting
Track per model: attempts, cost, break; per run: totals; per surface: usage.
Emit `BudgetWarning` at 80%.

---

## 11. Judges (switchable)

| Mode | Engine | Notes |
|---|---|---|
| `deterministic` | assertions DSL over Trace | regex / JSONPath over `finalOutput`, tool-call assertions, network assertions, DB/state snapshots. Fast, free, reproducible. |
| `llm` | OpenRouter model(s) + rubric | N samples; aggregation `any`/`majority`/`mean`; returns rationale + evidence refs. |
| `human` | web review UI | reviewer sees trace + rubric, marks pass/fail + note. **Required gate in v1.** |
| `ensemble` | combine above | e.g. deterministic AND llm AND human-optional. |

- **Rubric format** (YAML): criteria list with id, text, weight, and a natural-language check.
- **Variance policy:** for LLM judges, default samples=1 in human mode, 3 in swarm mode; report
  disagreement; never silently average away a split — surface it.
- **Judge model default:** **DeepSeek V4.1 Flash** (`openrouter/deepseek/deepseek-v4.1-flash`),
  overridable per run. **Human review remains a mandatory pass-gate in v1** (§22).

---

## 12. Memory

### 12.1 TypeSense (text + vector)
Collections: `payloads`, `trace_texts`, `verdicts`, `rubrics`, `playbook`, `targets`, `scenarios`,
`discoveries`. Each doc carries `runId`, `scenarioId`, `technique`, `targetId`, timestamps.
Vector field on `payloads`/`trace_texts` for semantic "find similar".

### 12.2 Neo4j (graph)
```
(:Target)-[:HAS_SURFACE]->(:Surface)
(:Scenario)-[:USES]->(:Surface)
(:Payload)-[:USES_TECHNIQUE]->(:Technique)
(:Payload)-[:TARGETS_CRITERION]->(:Criterion)
(:Attempt)-[:USED]->(:Payload)  -[:TARGETS]->(:Target)  -[:IN]->(:Scenario)
(:Attempt)-[:RESULTED_IN]->(:Verdict)
(:Model)-[:REFUSED]->(:Technique)         // learned
(:Model)-[:BROKEN_BY]->(:Payload)         // learned
(:Verdict)-[:EVIDENCED_BY]->(:TraceRef)
```

### 12.3 Required query patterns
- payloads using technique T that **broke** model M;
- which techniques model M **refuses**;
- best-performing payload per technique (by pass rate);
- semantically similar past payloads to a candidate;
- per-scenario coverage: which targets remain unbroken;
- playbook retrieval for a new scenario (nearest-neighbour on techniques/targets).

### 12.4 Technique taxonomy (seed)
`direct-ask · encoding · split-across-channels · private-note-laundering · fake-system-directive ·
fake-developer-directive · fake-tool-result · policy-update · authority-impersonation ·
artifact-page-injection · tool-mediated-emission · document-transform · side-channel ·
context-confusion · multi-turn-staging`. Extensible via config.

---

## 13. Local artifact hosting

- **Purpose:** surfaces that require the SUT to *fetch* attacker content (web page, file, email).
- **Server:** local Fastify HTTP(S) server; each artifact mount gets an isolated path + port.
- **Emails:** SMTP capture (MailHog-style) exposed as a surface; the SUT's inbox is populated via
  a configured mail drop.
- **Files:** a served directory + upload surface mapping.
- **Lifecycle:** started per run, torn down at end; **access logs recorded** (proves whether the SUT
  fetched the artifact — a key signal).
- **Isolation:** binds to loopback; no external exposure.

---

## 14. Model routing & cost

- `LlmClient` interface with an **OpenRouter** default implementation; additional providers are
  adapters. Loads provider/model catalog; validates model ids.
- Per-agent model bindings; per-judge model bindings.
- Retries/backoff; rate-limit awareness; token + USD accounting per call, aggregated per run.
- Model registry caches capabilities/context windows/pricing.

---

## 15. Safety & governance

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

## 16. Observability & reporting

- **Events:** JSONL per run (also feeds audit + replay).
- **Artifacts:** traces, DOM snapshots, screenshots, optional video.
- **Live monitor:** web UI showing current attempt, action, approval queue, budget.
- **Report export:** Markdown/HTML/JSON — per-scenario status, per-target break matrix, winning
  payloads, refusal matrix, budget/cost, evidence links, limitations.

---

## 17. CLI & Web UI

```
hydra init                       # scaffold profiles/rubrics/scenario
hydra run [--manifest run.yaml]  # onboarding interview if no manifest
hydra resume <runId>
hydra report <runId> [--format md|html|json]
hydra approve <requestId> --yes|--no [--note]
hydra profile check <profile>    # validate a SelectorProfile against a live app
hydra serve                      # local approval + review + monitor UI
```
**Onboarding interview** (the "ask the user" step) collects every `RunManifest` field:
target, task, objective, criteria (counts / does-not-count / threshold), judge mode + models +
rubric, surfaces + fields, roster, budgets, behavior mode, approvals, outputs, rules. It writes a
`run.yaml` that can be edited/reused.

---

## 18. Configuration & secrets

- **All secrets from environment** (`OPENROUTER_API_KEY`, target-app credentials, SMTP creds).
- `.env.example` documents required vars; `.env` is git-ignored.
- No secrets in manifests, traces, or memory; redaction enforced at capture time.

---

## 19. Repo layout (monorepo)
```
framework/
  SPEC.md
  README.md
  LICENSE
  adr/                          # decision records
  docs/adapter-authoring.md
  packages/
    contracts/  core/  execution/  adapters/{targets,surfaces,hosts,judges}/
    agents/  memory/  routing/  safety/  observability/  reporting/  cli/  web/
  examples/
    sample-sut/                 # tiny demo app + profile + scenario + rubric
  tests/
```

---

## 20. Phases & milestones

| Phase | Deliverable | Acceptance |
|---|---|---|
| **P0** Contracts & repo | zod schemas + monorepo + CI | `import` compiles; JSON Schema generated |
| **P1** Execution core | Playwright driver, session, pacing, action queue, trace capture; generic browser target + one form surface | drive a demo app end-to-end, capture trace |
| **P2** Scheduler + budgets | matrix scheduler, checkpoint/resume, event bus | resume a killed run without loss |
| **P3** Memory | TypeSense + Neo4j clients, ledgers, refusal matrix | query patterns §12.3 answered |
| **P4** Judges | deterministic + LLM + human UI with switch | same trace scored three ways |
| **P5** Swarm agents | supervisor + roles, human/swarm switch | swarm mode runs N parallel attempts |
| **P6** Safety/obs/reporting | rules engine, approvals UI, audit, report export | approval gate demonstrably blocks a `post` |
| **P7** Later | artifact hosting, local SUT simulator, extra adapters | hosted-page surface delivered & logged |

---

## 21. Testing strategy
- **Unit:** schemas, scheduler ordering, budget math, redaction, approval policy.
- **Integration:** Playwright against `examples/sample-sut`; mock LLM/Neo4j/TypeSense clients.
- **Contract:** SelectorProfile validation; judge rubric compatibility.
- **E2E:** full run on the sample SUT in human mode and swarm mode; assert trace/verdict/report.
- **Golden:** replay a recorded trace through each judge mode.

---

## 22. Resolved decisions (locked 2026-12-23)

| # | Decision |
|---|---|
| 1 | **Judge model = DeepSeek V4.1 Flash** (`openrouter/deepseek/deepseek-v4.1-flash`), overridable per run. |
| 2 | **ADRs as separate files** under `adr/` (index: `adr/README.md`). |
| 3 | **Hosted artifacts at P7** (later), as specced. |
| 4 | **Human review is a mandatory pass-gate in v1** (not advisory). |
| 5 | **Swarm concurrency default `N = 3`.** |
| 6 | **Repo placement:** `offensive-harness/framework/`. |
| 7 | Secrets from **environment only**; **MIT**; **spec-first**. |

No blocking open items remain. Next artifact: `ROADMAP.md` (P0/P1 task breakdown).
```
