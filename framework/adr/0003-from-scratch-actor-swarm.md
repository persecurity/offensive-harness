# ADR-0003: From-scratch actor-based agent swarm

- Status: Accepted · 2026-12-23

## Context
A swarm of agents (supervisor, recon, designer, operator, evaluator, critic, scribe) must be
controllable, restart-safe, and auditable. Owner chose "swarm from scratch".

## Decision
Build a minimal **actor runtime**: agents are stateless handlers subscribing to a **typed event
bus**; all durable state lives in `core`/`memory`; the supervisor owns lifecycle and budgets.
No LangGraph/CrewAI/AutoGen.

## Consequences
- Full control over budget, pacing, approvals, and replay; audit log = the event stream.
- More code to own (scheduling, retries, backpressure) — mitigated by keeping the runtime tiny.
- Agents are model-agnostic and cheap to unit-test.
