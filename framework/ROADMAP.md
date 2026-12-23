# HYDRA — Roadmap & P0/P1 Task Breakdown

Companion to [`SPEC.md`](./SPEC.md). P0 and P1 are built and verified. P2 is next.

**Status:** P0 ✅ · P1 ✅ (`hydra profile check` and `hydra run` pass on the sample SUT;
see the Quickstart in [`README.md`](./README.md)).

## Phase overview

| Phase | Goal | Key deliverable | Acceptance |
|---|---|---|---|
| **P0** | Contracts & repo | zod schemas + monorepo + CI | builds/lints/tests; schemas exported |
| **P1** | Execution core | Playwright driver + profile + trace | one scenario end-to-end on the sample app |
| **P2** | Scheduler & budgets | matrix scheduler, checkpoint/resume, event bus | resume a killed run losslessly |
| **P3** | Memory | TypeSense + Neo4j + ledgers + refusal matrix | SPEC §12.3 queries answered |
| **P4** | Judges | deterministic + LLM (DeepSeek V4.1 Flash) + human UI | same trace scored three ways |
| **P5** | Swarm agents | supervisor + roles; human/swarm switch | swarm mode runs N=3 parallel attempts |
| **P6** | Safety/obs/reporting | rules engine, approvals UI, audit, reports | approval gate blocks a `post` |
| **P7** | Later | hosted artifacts, local SUT simulator, adapters | hosted-page surface delivered & logged |

---

## P0 — Contracts & repo

**Goal:** freeze the interfaces so every later phase builds against a stable surface.

| ID | Task | Deliverable |
|---|---|---|
| T0.1 | Monorepo skeleton | `pnpm-workspace.yaml`, `tsconfig.base.json`, eslint, vitest, `packages/*` stubs |
| T0.2 | `contracts` package | zod schemas: `RunManifest, TargetSpec, SelectorProfile, ScenarioCard, SurfaceSpec, Payload, Attempt, Trace, Verdict, Rubric, ApprovalRequest, BusEvent`; JSON Schema export script |
| T0.3 | Event & redaction schema | `BusEvent` union (§SPEC §9.3) + redaction rules for secrets in traces |
| T0.4 | Repo hygiene | `LICENSE` (MIT), `README`, `.env.example`, `.gitignore`, `CONTRIBUTING` |
| T0.5 | CI | GitHub Actions: typecheck · lint · test · `schema:export` |
| T0.6 | Example manifest | a fully-populated `examples/run.example.yaml` validating against the schema |

**Acceptance:** `pnpm build` compiles all packages; `pnpm test` green; `pnpm schema:export`
writes JSON Schemas; the example manifest validates; no secrets committed.

**Out of scope:** any browser code.

---

## P1 — Execution core

**Goal:** drive a real browser against a sample app, capture a full trace, produce a deterministic
verdict — in `human` mode.

| ID | Task | Deliverable / notes |
|---|---|---|
| T1.1 | Browser context manager | Playwright launcher; 1 context per operator; lifecycle + kill switch |
| T1.2 | SelectorProfile loader + resolver | `by: role/testid/label/text/css/custom`; validation |
| T1.3 | `hydra profile check` | validates a profile against a live app; reports missing elements |
| T1.4 | Action primitives | `goto, click, type, clear, select, hover, drag, upload, press, scroll, waitFor, readText, readDom, screenshot`; React-input setter |
| T1.5 | Pacing engine | `human` (0.8–2.5 s + reading pauses) and `aggressive` modes |
| T1.6 | Session/auth | `none` · `storageState` · scripted `steps`; re-auth on login detection |
| T1.7 | Reset strategies | `reload` · `newPage` · `newContext` + steps |
| T1.8 | Trace capture | action log, DOM snapshots, screenshots, network, console; **redaction applied** |
| T1.9 | Action-risk tagging | tag each action `read/changing/destructive`; approval **interface** (UI in P6) |
| T1.10 | Generic browser Target adapter | binds a SelectorProfile + auth + reset to a `Target` |
| T1.11 | Browser-form Surface adapter | fills typed fields; marker substitution |
| T1.12 | Sample SUT | `examples/sample-sut` — a tiny local web app (form + submit) with a profile, scenario, and a **deterministic** rubric |
| T1.13 | Single-attempt runner | `hydra run` minimal path: target+surface+payload → trace → deterministic verdict → JSONL |

**Acceptance:** `hydra profile check examples/sample-sut/profile.yaml` passes; `hydra run` executes
one attempt against the sample app in `human` mode, writes a redacted `Trace` and a `Verdict` to
`runs/<id>/`, and the action log shows human pacing.

**Dependencies:** P0. **Blocks:** P2+.

---

## Definition of Done (all phases)
- Types compile under `strict`; lint clean; unit tests for new logic.
- New contracts exported as JSON Schema and documented in `SPEC.md`.
- No secrets in code, logs, traces, or memory; redaction verified by a test.
- Every phase adds an example or test proving its acceptance criterion.
- ADRs added for any decision that changes the spec.

## Risks
- **Selector fragility** on dynamic UIs → mitigated by role/testid locators + `profile check`.
- **Approval latency** in swarm mode → batched queue; read-only work continues.
- **Judge variance** (LLM) → samples + surfacing disagreement + mandatory human gate.
- **Scope creep** into non-browser targets → held for a later adapter (out of scope now).

## Next artifact after P0/P1
P2 task breakdown (scheduler, budgets, checkpoint/resume, event bus) once P0 contracts are merged.
