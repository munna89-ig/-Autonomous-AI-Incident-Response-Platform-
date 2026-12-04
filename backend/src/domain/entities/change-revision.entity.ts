import type { Json } from './audit-event.entity.js';
export interface ChangeRevision {
  id: string;
  source: 'git' | 'gitops' | 'k8s-audit' | 'feature-flag';
  object: string;
  field: string;
  previousValue: Json;
  currentValue: Json;
  principal: string;
  committedAt?: string;
  mergedAt?: string;
  syncedAt?: string;
}
