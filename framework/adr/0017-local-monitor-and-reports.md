# ADR-0017 — Local monitor and versioned review reports

Status — Accepted for P7

## Context

The global stop marker blocks new browser sessions.
The marker alone cannot confirm that another process closed a context.
A reviewer also needs to distinguish an earlier decision from the current decision after a retest.

## Decision

Each driver publishes one record per context under the shared control directory.
The record contains public identifiers, activity, approval state, budget limits and a timestamp.
A driver replaces its record through an atomic rename.
A missing heartbeat makes the state of a live context unknown.
The driver confirms closure only after the context and browser close.
The marker remains the authority for a stop.

The monitor binds to the IPv4 loopback address.
The CLI prints a URL with a random session token in its fragment.
The page removes the fragment and sends the token in an authorization header.
The server checks the host and origin. Only a same-origin POST can request a stop.
The web interface cannot restart browsers, grant approvals or select files.

The core reads one consistent SQLite snapshot and verifies current evidence.
The version 1 `ReviewReport` contract preserves each leaf, attempt, evidence version and review history.
It includes evidence references, quality, limitations, counterevidence and recorded model usage.
The CLI rechecks the source before display and export.
It reports the current state of each decision separately from the saved decision.

## Consequences

The monitor shows all contexts in the control directory. The report covers one run.
Reports require neither search service. Reports never change SQLite.
A missing source or damaged current evidence prevents a claim of freshness.
A static export describes the comparison at export time.
Keep the original snapshot for later comparisons.

The control directory retains the 50 newest finished records. A context record contains no page text or action arguments.
Protect the monitor URL and report files. Anyone with the URL and local access can request a global stop.
P7 adds no scheduler, budget enforcement or remote administration.
