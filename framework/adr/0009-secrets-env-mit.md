# ADR-0009: Secrets from env; MIT; spec-first

- Status: Accepted · 2026-12-23

## Context
The project is open source and must never leak credentials. The owner asked for a detailed spec
before code.

## Decision
All secrets come from **environment variables** (`OPENROUTER_API_KEY`, target-app creds, SMTP);
`.env` is git-ignored, `.env.example` documents required vars, and no secret is written to
manifests/traces/memory (redaction at capture). License: **MIT**. Delivery is **spec-first**: the
detailed `SPEC.md` precedes implementation.

## Consequences
- Safe to publish; contributions cannot accidentally commit secrets.
- Redaction is a hard requirement of the trace capture path.
- Code starts only after the spec is accepted; `ROADMAP.md` sequences P0→P7.
