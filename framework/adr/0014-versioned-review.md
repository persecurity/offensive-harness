# ADR-0014 — Human review and retest history

Status — Accepted for P4

## Context

An automatic match can indicate a defect. A reviewer needs the exact evidence version and its limitations.
A later selection must preserve the previous review. Recovery must never repeat an external action.

## Decision

Use the CLI as the local review interface. Keep SQLite schema 2 and the existing event transaction.
Store review records as typed events. Keep human decisions in the existing status events.
Identify each decision by run, leaf, attempt, evidence version, reviewer, timestamp and event ID.
Use local reviewer attestations. They do not authenticate a person.

| Command | Source | Result |
|---|---|---|
| Change the selection for the same attempt | Pending or completed review | Return the leaf to running and mark the previous decision stale |
| Reopen a review | Completed assessment or updated selection | Verify the current selection and enter pending review |
| Start a retest | Completed assessment with satisfied dependencies | Reserve a new attempt ID and enter running |
| Record a decision | Pending review | Check the revision and version before the existing decision transaction |

A retest records the previous attempt ID, scenario version, rubric version and application configuration ID.
Only the reserved attempt can supply new evidence. A retest never launches a browser.
Review metadata and model assessments cannot finalize a decision.
The operator can record an inconclusive outcome without readable files.
The core preserves P2 and P3 history. It derives stale decisions from events and excludes them from current coverage.
A change to another leaf does not invalidate a decision.

The provider adapter validates the catalog and options before a call.
Persist structured outcomes, identifiers and numeric telemetry only. Keep prompts and replies out of the event stream.
Use a separate local stop control for browser contexts. A restart permits new contexts only.

## Consequences

Replay and restore use the same transition rules as the CLI.
Historical results remain available after a retest. Old clients cannot read the new event types.
The web interface remains in P7.
