# ADR-0016 — Proposals for local fixtures

Status — Accepted for P6

## Context

An operator needs to inspect dependencies and find requirements without cases before a run exists.
The current tree store accepts a validated plan and records its creation.
A proposed case provides no evidence of an actual test.

## Decision

Use two pure functions in `@hydra/planning` for analysis and proposal generation.
The operator supplies one root, requirements, dependencies and optional fixture names in a `PlanBrief`.
The analysis uses the same graph checks as TestTree.
It reports each leaf without a fixture as a gap.

Generate one synthetic example per leaf from a fixed local template.
Keep the input and expected output in the versioned `PlanProposal`.
Reject incomplete proposals, unknown fields, invalid links and changes to template values.
Inspection lists dependencies and the leaves that can enter the ready state.

Keep the proposal in a separate file. Import only its `TestPlan` through the existing tree store.
Validate the file again before the CLI opens SQLite.
The operator can inspect a file without a database or network connection.
The CLI never interprets requirement text as instructions.

## Consequences

The same brief produces the same proposal. The operator selects the fixture and checks its relevance.
Coverage here measures the assignment of examples to requirements. It says nothing about test results.
The operator must retain the proposal file to preserve the examples.
Import creates a run at revision 1. It records no attempt, evidence or decision.
The existing SQLite schema and archive format remain valid.

The commands require no browser, model, search service or scheduler.
A change to the template values requires a new proposal version.
