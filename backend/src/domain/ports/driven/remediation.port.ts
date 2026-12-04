import type { Fields } from '../../entities/audit-event.entity.js';
export interface RemediationCommand {
  idempotencyKey: string;
  target: string;
  precondition: Fields;
  parameters: Fields;
}
export interface Remediation {
  execute(command: RemediationCommand): Promise<Fields>;
  undo(command: RemediationCommand): Promise<Fields>;
}

/* ---------- Phase 6: GitOps-native remediation gateway ---------- */

export interface FieldRestore {
  path: string;
  /** Value the attributed change set (what is live now). */
  from: unknown;
  /** Value the revert restores. */
  to: unknown;
}

export interface RevertRequest {
  idempotencyKey: string;
  incidentId: string;
  object: string;
  revertOf: string;
  restores: FieldRestore[];
  evidence: string[];
  at: number;
  /** Opaque simulation settings from the fixture (`remediation_sim`). */
  simulation: Fields;
}

export interface MitigationRequest {
  idempotencyKey: string;
  incidentId: string;
  mechanism: string;
  target: string;
  at: number;
  simulation: Fields;
}

/**
 * Side effects of remediation. Every call is keyed by the action's
 * idempotency key, so a retried call never applies a second effect.
 */
export interface RemediationGateway {
  readonly kind: string;
  openRevertPr(
    r: RevertRequest,
  ): Promise<{ pr: string; url: string; branch: string }>;
  checkPr(
    pr: string,
    r: RevertRequest,
  ): Promise<{
    ci: 'passed' | 'failed';
    checks: string[];
    approvedBy: string | null;
  }>;
  mergeAndSync(
    pr: string,
    r: RevertRequest,
  ): Promise<{
    revision: string;
    controller: string;
    synced: boolean;
    syncedAt: number;
    detail: string;
  }>;
  closePr(pr: string, r: RevertRequest): Promise<Fields>;
  /** Re-applies the revision that was live before the remediation. */
  reapplyRevision(
    object: string,
    revision: string,
    r: RevertRequest,
  ): Promise<Fields>;
  setAutoSync(app: string, enabled: boolean, key: string): Promise<Fields>;
  apply(
    m: MitigationRequest,
  ): Promise<{ applied: boolean; detail: string; at: number }>;
  undo(m: MitigationRequest): Promise<Fields>;
}
