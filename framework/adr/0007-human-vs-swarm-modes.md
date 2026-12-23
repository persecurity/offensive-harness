# ADR-0007: Human (default) vs swarm modes; N=3

- Status: Accepted · 2026-12-23

## Context
The framework should behave like a careful human by default, but also support aggressive parallel
testing. Approvals for changing actions must always apply.

## Decision
A per-run `mode: human | swarm`. `human` = 1 operator, human pacing (0.8–2.5 s + reading pauses),
serial attempts, interactive approvals. `swarm` = **N operators, default N = 3**, isolated browser
contexts, minimal pacing, parallel matrix cells, batched approvals. Approvals and scope/audit are
identical in both modes.

## Consequences
- Default behavior is safe and reproducible; swarm is opt-in and clearly attributed in the report.
- Parallel browser contexts increase resource use and account-noise — bounded by N and budgets.
- Mode is recorded on every event so results are always comparable.
