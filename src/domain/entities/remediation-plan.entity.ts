export interface RemediationPlan {
  id: string;
  incidentId: string;
  ladderLevel: string;
  idempotencyClass: 'idempotent' | 'non-idempotent' | 'irreversible';
  reversible: boolean;
  affectedServices: string[];
  approval: 'pending' | 'approved' | 'rejected' | 'not-required';
}
