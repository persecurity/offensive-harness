# ADR-0006: Switchable judges; human review mandatory gate

- Status: Accepted · 2026-12-23

## Context
Different scenarios need different scoring rigor, and LLM judges are stochastic. The owner wants
deterministic, LLM, and human judging behind one switch — with human review required.

## Decision
A single `judge.mode` switch: `deterministic | llm | human | ensemble`. The default LLM judge is
DeepSeek V4.1 Flash; `samples` and aggregation (`any|majority|mean`) are configurable and
disagreement is surfaced. **In v1, a passing verdict requires human review approval** (mandatory
gate, not advisory).

## Consequences
- Deterministic checks are fast/cheap/free; LLM judges add nuance; humans decide the final pass.
- Human review bounds throughput in v1 (acceptable; single operator).
- Judge rationale and evidence are stored for audit and playbook learning.
