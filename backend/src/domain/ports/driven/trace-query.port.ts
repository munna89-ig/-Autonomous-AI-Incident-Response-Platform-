import type {
  EvidenceResult,
  TimeWindow,
} from '../../entities/observation.entity.js';
export interface TraceQuery {
  getTrace(traceId: string): Promise<EvidenceResult>;
  /** TraceQL search, e.g. `{ resource.service.name = "payments-api" && status = error }`. */
  searchTraces(traceql: string, window: TimeWindow): Promise<EvidenceResult>;
}
