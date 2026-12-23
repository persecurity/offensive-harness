# ADR-0010: P1 execution-core conventions

- Status: Accepted · 2026-12-23

## Context
P1 adds the first code: a Playwright driver, a form surface, trace capture, and a deterministic
judge. The driver must gate changing actions, but the approval UI arrives in P6. The runner must
submit a form and read the assistant reply, but the contracts name no submit button.

## Decision
- Add type aliases to `@hydra/contracts` for the `ActionRisk`, `SemanticAction`, and `DriverAction`
  enums. This change is additive. It does not change any schema.
- Serialize all driver actions through one queue per context. Run `read` actions free. Send
  `changing` and `destructive` actions to an `ApprovalGate` first.
- Ship two P1 gates: `AttestedOperatorGate` approves under a named operator; `DenyAllGate` refuses.
  The default posture is "deny if unsure". The P6 web UI replaces these gates.
- Use two runner conventions. The submit control is the profile element `<surfaceId>.submit`. The
  assistant reply is the profile element `assistant.reply`. Override both with CLI flags.
- Redact secrets at capture time in `TraceRecorder`, before the trace holds any string.

## Consequences
- P1 runs non-interactively with `--approve-all`. The audit log records every approval.
- A changing action without approval is blocked and recorded. No content is posted.
- The submit and reply conventions keep the manifest small. Non-standard apps use the flags.
- The approval gate is a stable seam. P6 adds the queue behind the same interface.
