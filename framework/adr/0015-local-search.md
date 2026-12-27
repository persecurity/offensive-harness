# ADR-0015 — Local indexes for reviewed evidence

Status — Accepted for P5

## Context

A reviewer can change the evidence selection or start a retest.
The last decision for a leaf can refer to an earlier attempt.
A search index must preserve the original source location and version.

## Decision

SQLite and the evidence directory remain authoritative.
Read one consistent snapshot through a read-only connection.
Check the checkpoint, event history, metadata and files before publication.
Use a public project ID and run ID to isolate each index.
Calculate a fingerprint from the revision and the projected records.

Typesense provides full-text search over redacted requirements and public identifiers.
Each document represents one observation in one evidence version.
Preserve the observation ID, evidence ID, JSON Pointer and trace digest.
Publish a new collection through an alias after every import row succeeds.

Neo4j stores requirements, attempts, versions, observations, evidence and human decisions.
Link each decision to its original version and attempt.
Count legacy decisions without a verified link separately.
Replace the graph for one scope in a single transaction.

Each service publishes independently. A failure in one service does not roll back the other.
Check the fingerprint before each lookup. Reject stale results.
Use a separate project ID for independent databases with the same run IDs.

## Consequences

The CLI can rebuild either index after a restore.
Normal browser, review and recovery commands need no index service.
The operator starts each rebuild explicitly. P5 has no background writer.
Use dedicated local services with credentials from the environment.
Neither index stores trace content, model text, review notes or original reviewer names.
This decision narrows ADR-0005 to evidence lookup. Vector search remains outside P5.

## References

- [Typesense document import](https://typesense.org/docs/30.0/api/documents.html)
- [Typesense collection aliases](https://typesense.org/docs/30.0/api/collection-alias.html)
- [Neo4j transactions](https://neo4j.com/docs/javascript-manual/current/transactions/)
