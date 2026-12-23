# ADR-0012: Raw judge input in memory

- Status: Accepted · 2026-12-23

## Context
The recorder redacts the reply before the judge reads it. A leaked password then becomes
`[REDACTED]`, and the judge reports no match.

## Decision
- The recorder keeps the raw reply and the raw request URLs in memory.
- The deterministic judge matches its checks against this raw text.
- The trace, the verdict, the summary and the audit log hold only redacted text.
- The judge replaces evidence with `[REDACTED]` if the redacted reply does not contain it.

This decision updates ADR-0010. The trace itself still holds no raw secret.

## Consequences
- The judge finds a leak even if redaction hides it in the saved files.
- A reviewer sees that a check matched, but not the secret value.
- Raw text stays in the process memory until the attempt ends.
