import type {
  EvidenceResult,
  TimeWindow,
} from '../../entities/observation.entity.js';
export interface MetricsQuery {
  queryMetrics(
    metric: string,
    labels: Record<string, string>,
    window: TimeWindow,
  ): Promise<EvidenceResult>;
}
