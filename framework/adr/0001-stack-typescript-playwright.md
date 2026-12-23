# ADR-0001: TypeScript + Playwright + pnpm monorepo

- Status: Accepted · 2026-12-23

## Context
Targets are **browser-UI only**. The framework needs mature browser automation, strong typing for
many contracts, and a single-machine monorepo layout. No stack preference was given.

## Decision
Use **TypeScript (strict), Node 20+**, **Playwright** for automation, **pnpm workspaces** for the
monorepo, **zod** for contracts (exported to JSON Schema), **Vitest** for tests.

## Consequences
- Playwright's ecosystem and TS types are first-class; React-input handling and tracing are native.
- One language across contracts, adapters, agents, CLI, and web UI — easier to open-source.
- Non-Node environments are not supported (acceptable; single machine, own tooling).
