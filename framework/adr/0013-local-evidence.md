# ADR-0013 — Versioned local evidence

Status — Accepted for P3

## Context

P2 records evidence IDs without checking the source. An attempt directory can disappear.
ADR-0012 permits a judge to see raw values in memory. An archived trace cannot reproduce all such matches.

## Decision

Use the existing SQLite database and a private directory beside it.
The first writable connection upgrades schema 1 to 2 in a transaction.
It adds an index of versioned evidence sets. It preserves P2 events and snapshots.
Read-only connections can still inspect schema 1.

Each trace identifies a run and an attempt. The first import binds that pair to one leaf and one redacted trace digest.
An operator selects source locations by JSON Pointer. The parser accepts complete records or the final output and error fields.
It never reads paths from a trace. P3 accepts JSON evidence only.
The parser omits media references and masks unstructured tool arguments, tool results and snapshot HTML.
It also masks typed text in action errors and in the trace error.
A redaction marker means the original value remains unavailable. It never proves a raw match.

A source reference identifies an exact location in the preserved trace.
Observation IDs include that reference. Evidence IDs include the observation ID and artifact digest.
Equal bytes share one file. Equal text at different locations retains distinct observation IDs.

Each immutable set records the run, leaf, attempt, version, trace digest, trace length and selected observations and evidence.
A change replaces the current selection. Each leaf starts at version 1.
An identical selection has no effect.
A submission must name the current attempt, version and complete set of IDs.
The core verifies bytes under the SQLite write lock before submission and before a `passed` or `failed` decision.
A P2 pending review requires a verified link before these decisions.
P4 will handle renewed reviews of completed leaves.

An `inconclusive` decision does not require the files. Thus, a lost file cannot block a retest.
A repeated import of the current selection restores missing files.
An import cannot link an ended attempt again.

The writer publishes complete files before it commits the index, checkpoint and event.
Import, restore and cleanup share a SQLite write lock.
A crash can leave orphan files. Cleanup protects all historical versions.
Replay requires only events. File verification remains a separate operation.

## Consequences

Use a dedicated local disk and a private database path. Keep the adjacent directory with its database.
A portable archive contains one run, its events and its verified files.
Restore requires a new run ID in the destination database. It preserves the original identifiers.
Digests detect changes relative to the manifest. They do not authenticate the author.
Only restore archives from trusted sources.
