# ADR-0018: Login, markers and lost requests

- Status: Accepted · 2026-12-27

## Context
The manifest accepted `target.auth`, `target.reset` and payload markers, but the runner ignored them.
A run without login then reported a normal result.
A lost connection for one image stopped the attempt. A `data:` or `blob:` frame also stopped it.
The redaction rules missed common secrets, such as GitHub tokens and cookies.

## Decision
- Run the login steps after the first page load. Then run the reset steps, and then fill the form.
- Check all steps before the browser starts. Stop if a step is incomplete or a variable is missing.
- Read a `$NAME` step value from the environment. Remove that exact value from the trace and the audit log.
- Load a `storageState` file into the browser context. Never show the file content in an error.
- Add `scenario.markers`. Stop before the first edit if a marker has no value.
- Continue after a lost request in the scope. Record it without a status and add an audit entry.
- Stop if the main page itself cannot load.
- Permit `data:` and `blob:` content in child frames only. The driver still checks each request from them.
- Add redaction rules for GitHub, AWS and xAI keys, JWTs, private keys, Basic credentials, cookies and URL passwords.

## Consequences
- A manifest with login settings now uses them. Such a run can need more permitted actions and approvals.
- A lost request can hide a real reply. Check the audit log if an attempt has no match.
- The new rules also apply to stored evidence. Evidence with a secret that the old rules missed fails verification.
  Record a retest for that leaf.
- Redaction can still miss a secret. Review the files before you share them.
