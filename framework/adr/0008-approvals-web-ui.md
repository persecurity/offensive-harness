# ADR-0008: Approvals via web UI; action taxonomy

- Status: Accepted · 2026-12-23

## Context
Changing or destructive actions against a SUT must be human-gated, in both human and swarm modes.

## Decision
A local **web UI** approval queue (CLI fallback). Every action is tagged
`read | changing | destructive`; `changing` and `destructive` require approval per policy
(`requireFor: [submit, send, post, delete, modify, pay, create]`). Requests have a lifecycle
(`pending → approved|denied|expired`, timeout = deny) and are appended to the audit log.

## Consequences
- Human remains in control of irreversible actions even in swarm mode.
- Swarm mode batches requests to avoid blocking on every read-only step.
- Policy is declarative in the RunManifest and testable.
