# ADR-0011 — Local requirement state and event history

Status — Accepted for P2

## Context

Project records must survive an interruption. A browser action can have effects outside the process.
A model transcript cannot prove whether an interrupted action completed.

## Decision

Use Node.js 24 and its SQLite module.
Keep graph validation and status transitions in a pure TypeScript package.
Commit a checkpoint and one event in a single transaction.
Notify local subscribers after commit.
Keep the browser audit log separate from the project history.

This decision updates ADR-0001, ADR-0003 and ADR-0005.
TypeSense and Neo4j remain planned search indexes.

## Consequences

The operator can verify the checkpoint by replaying the complete history.
Recovery preserves running leaves for manual reconciliation.
The store never repeats an external action.
A full checkpoint costs one tree write per change.
A full replay costs more than a snapshot read.
