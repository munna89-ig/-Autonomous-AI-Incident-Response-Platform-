import type {
  EvidenceResult,
  TimeWindow,
} from '../../entities/observation.entity.js';
export interface ChangeEventQuery {
  listChanges(object: string, window: TimeWindow): Promise<EvidenceResult>;
}
