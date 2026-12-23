# ADR-0005: Memory = TypeSense + Neo4j

- Status: Accepted · 2026-12-23

## Context
The framework must learn across runs: find similar past payloads, know which techniques a model
refuses, and track which payloads broke which models.

## Decision
**TypeSense** for text + vector search (payloads, trace texts, verdicts, playbook) and **Neo4j**
for the relationship graph (Target/Model/Scenario/Surface/Payload/Technique/Attempt/Verdict).
Memories are written from the event stream; required query patterns are enumerated in SPEC §12.3.

## Consequences
- Two stores to operate locally (docker-compose), acceptable on a single machine.
- Rich retrieval ("what broke model X", "techniques model Y refuses") drives payload design.
- Both stores are optional in tests via mock clients.
