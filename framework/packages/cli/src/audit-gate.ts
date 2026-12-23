import type { ApprovalDecision, ApprovalGate, ApprovalRequest } from "@hydra/execution";

export interface AuditEntry {
  ts: string;
  request: ApprovalRequest;
  decision: ApprovalDecision;
}

/** Wraps any gate and records every request + decision for the audit log. */
export class AuditingGate implements ApprovalGate {
  readonly entries: AuditEntry[] = [];
  constructor(private readonly inner: ApprovalGate) {}

  async request(req: ApprovalRequest): Promise<ApprovalDecision> {
    const decision = await this.inner.request(req);
    this.entries.push({ ts: new Date().toISOString(), request: req, decision });
    return decision;
  }
}
