import type {
  EvidenceResult,
  TimeWindow,
} from '../../entities/observation.entity.js';
export interface LogQuery {
  queryLogs(service: string, window: TimeWindow): Promise<EvidenceResult>;
}
