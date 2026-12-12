export type SourceAuditException = {
  id: string;
  rule: string;
  scope: { path: string; selector?: string };
  property: string;
  value: string;
  reason: string;
  owner: string;
  evidence: string;
  reviewDate: string;
  removalCondition: string;
};

export type RuntimeAuditException = {
  id: string;
  rule: string;
  scope: { fixture: string; theme?: string };
  selector: string;
  property: string;
  value: string;
  reason: string;
  owner: string;
  evidence: string;
  reviewDate: string;
  removalCondition: string;
};

export type AuditException = SourceAuditException | RuntimeAuditException;
export function validateAuditExceptions(exceptions: unknown): AuditException[];
export function matchAuditException(finding: Record<string, unknown>, exceptions: readonly AuditException[]): AuditException | null;
export const auditExceptionRuleIds: Readonly<{ source: readonly string[]; runtime: readonly string[] }>;
