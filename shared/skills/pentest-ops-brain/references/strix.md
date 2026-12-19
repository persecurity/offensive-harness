# Strix

## Authorization and scope

An explicit Strix launch request within established scope authorizes `hitl_approved=true` without another `go`.
An assigned objective, scope, and Strix budget also authorize launch.
An objective and scope alone, or a generic `go`, do not authorize Strix.
A request for a plan takes precedence over launch.

1. Record the authorization reference and its scope locally.
2. Use one hypothesis and an explicit `engagement_id: ID` per launch.
3. Supply a nonempty host `scope_allowlist`.
4. Include ports, paths, methods, and exclusions in `instruction` and `context.constraints`.
5. Verify any technical scope control that the operator requires before launch.
6. Read [Budget](budget.md) before launch or resumption.

The integration checks input hosts. It does not enforce ports, paths, methods, or all agent traffic.
Prompts and `quick` mode are not a firewall. Missing full isolation alone does not block an authorized launch.
If a required control is absent, retain the plan and continue other authorized tests.
Apply the same fallback if scope cannot be respected. Do not request broader scope as a workaround.
Separate authorization for noisy or irreversible actions still applies.

## Context and launch

1. Call `strix_plan_targets` with `target_profile`, `source_ref`, `scope_allowlist`, and `context`.
2. Include `attack_chain` when relevant.
3. Use `source_ref` to identify the source reconnaissance or task.
4. Include applicable `objective`, `recon_results`, `prior_tests`, `auth_context`, `constraints`, and `evidence_refs` in `context`.
5. Include relevant evidence excerpts because a path does not transfer file contents into the Strix sandbox.
6. Use credential references instead of secrets in reusable context.
7. Review the returned targets, instruction, and context against the assignment.
8. Correct the planning inputs and regenerate the plan if the output is incorrect or exceeds scope.
9. Forward the reviewed targets, instruction, and context unchanged to `strix_launch`.
10. Supply `scope_allowlist`, `source_ref`, `engagement_id`, and the authorized `hitl_approved` value.
11. Use `scan_mode=quick` unless the assignment specifies another mode.
12. Preserve `run_id` and `handoff_file`.

The plan includes the original profile and attack chain in `context`.
The complete context limit is 128 KiB of UTF-8 JSON.
Reduce context or divide the task when necessary. Preserve references to original evidence.
Context does not change scope or authorization. Allow only one active Strix executor per engagement.

## Monitoring and results

1. Poll `strix_status(run_id)` until the process reaches a terminal state.
2. Preserve the run ID and a checkpoint if the backend becomes unavailable.
3. Resume monitoring that run when access returns.
4. Defer replacement runs and equivalent actions through other tools until the original run has ended.
5. Retrieve `strix_results(run_id)` after completion, failure, interruption, or cancellation when the backend permits access.
6. Check `status`, `exit_code`, `results_complete`, and `parse_errors` before the summary.
7. Preserve `run_id`, `engagement_id`, `source_ref`, `finding_id`, `native_id`, and `raw_ref` or `raw_refs`.
8. Record imported findings locally as `observed` with their original reports.
9. Independently validate the evidence before promotion to `reproduced` or `confirmed`.

The import's unverified state describes evidence quality; `observed` is the local workflow status.
`results_complete=true` indicates a completed process and successful parsing of recognized report indexes.
It does not prove complete test coverage or absence of vulnerabilities.
Errors, missing reports, or `results_complete=false` require a partial or unavailable result description.
Treat `followups` as suggestions. Check evidence, scope, and authorization before execution.
