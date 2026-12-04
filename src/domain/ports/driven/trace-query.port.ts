import type { EvidenceResult } from '../../entities/observation.entity.js';
export interface TraceQuery {
  getTrace(traceId: string): Promise<EvidenceResult>;
}
