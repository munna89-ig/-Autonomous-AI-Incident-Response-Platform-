import type { Fields, Json } from './audit-event.entity.js';
export interface RequestObservation extends Fields {
  id: string;
  timestamp: string;
  outcome: string;
}
export interface MetricSeries {
  id: string;
  name: string;
  labels: Fields;
  window_start: string;
  window_end: string;
  value: number;
}
export interface LogLine {
  id: string;
  timestamp: string;
  service: string;
  level: string;
  message: string;
  trace_id?: string;
}
export interface TraceSpan {
  id: string;
  trace_id: string;
  span_id: string;
  service: string;
  span_kind: string;
  attributes: Fields;
}
export interface TimeWindow {
  start: string;
  end: string;
}
export interface Evidence {
  id: string;
  source: string;
  timestamp: string;
  attributes: Fields;
  /** URL that re-runs the query producing this record in the backend's own UI/API. */
  link?: string;
}
export interface EvidenceResult {
  records: Evidence[];
  gaps: string[];
  /** Which adapter answered, e.g. prometheus or collector-export (failover). */
  servedBy?: string;
  query?: { language: string; text: string; link: string };
}
export interface Fixture {
  source: string;
  digest: string;
  evidence: Json;
  observations: RequestObservation[];
}
