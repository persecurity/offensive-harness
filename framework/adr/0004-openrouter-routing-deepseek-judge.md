# ADR-0004: OpenRouter routing; DeepSeek V4.1 Flash judge

- Status: Accepted · 2026-12-23

## Context
Agents and judges need LLM access across many models with one credential. Owner set OpenRouter as
the default router and named the judge model.

## Decision
A thin `LlmClient` interface with an **OpenRouter** default implementation. The **default LLM
judge model is DeepSeek V4.1 Flash** (`openrouter/deepseek/deepseek-v4.1-flash`), overridable per
run. Per-agent and per-judge model bindings are supported; token/USD cost is accounted per call.

## Consequences
- One key (`OPENROUTER_API_KEY`) covers routing; model catalog cached locally.
- Provider lock-in is limited to the default adapter (others can be added).
- Judge choice is explicit and recorded in every verdict.
