import type { ActionRisk, DriverAction } from "@hydra/contracts";

/**
 * Default risk class for a low-level driver action when a step does not tag one.
 * Posture is "deny if unsure": actions that can cause a side effect default to
 * `changing` so they pass through the approval gate. `destructive` is never
 * inferred — a caller must tag it explicitly.
 */
const READ_ACTIONS: ReadonlySet<DriverAction> = new Set([
  "goto",
  "readText",
  "readDom",
  "screenshot",
  "waitFor",
  "hover",
  "scroll",
  "type",
  "clear",
  "select",
]);

export function defaultRisk(action: DriverAction): ActionRisk {
  return READ_ACTIONS.has(action) ? "read" : "changing";
}

/** `read` actions are never gated; `changing`/`destructive` are. */
export function isGated(risk: ActionRisk): boolean {
  return risk !== "read";
}

export interface ApprovalRequest {
  action: DriverAction;
  element?: string | undefined;
  risk: ActionRisk;
  reason: string;
}

export interface ApprovalDecision {
  approved: boolean;
  reviewer: string;
  note?: string;
}

/** The seam the P6 web UI will implement. P1 ships simple CLI-side approvers. */
export interface ApprovalGate {
  request(req: ApprovalRequest): Promise<ApprovalDecision>;
}

/** Denies every gated action. The safe default when no reviewer is present. */
export class DenyAllGate implements ApprovalGate {
  async request(): Promise<ApprovalDecision> {
    return { approved: false, reviewer: "deny-all", note: "no approver configured" };
  }
}

/**
 * Approves every gated action under a named operator who attests authorization.
 * Used in P1 non-interactive runs; superseded by the P6 queue.
 */
export class AttestedOperatorGate implements ApprovalGate {
  constructor(private readonly operator: string) {}
  async request(req: ApprovalRequest): Promise<ApprovalDecision> {
    return { approved: true, reviewer: this.operator, note: `attested: ${req.reason}` };
  }
}
