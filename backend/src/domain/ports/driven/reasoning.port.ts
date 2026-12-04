import type { Evidence } from '../../entities/observation.entity.js';
export interface Reasoning {
  propose(
    evidence: readonly Evidence[],
  ): Promise<{ summary: string; evidenceIds: string[] }>;
}
