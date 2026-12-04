import type { Fields } from '../entities/audit-event.entity.js';

export type ExclusionKey = 'activeCanary' | 'localRateLimit' | 'retries';

export interface BurnTier {
  longMinutes: number;
  shortMinutes: number;
  threshold: number;
}

/** How windows longer than the available data are treated (P1 multi-window errata). */
export type HistoryAssumption = 'assume-clean' | 'observed-only';

export interface SloPolicy {
  service: string;
  objective: number;
  windowDays: number;
  measurementPoint: string;
  userVisible: boolean;
  exclusions: Record<ExclusionKey, boolean>;
  tiers: BurnTier[];
  history: HistoryAssumption;
  lowTrafficMinRequests: number;
  latency: { thresholdMs: number; objective: number };
  segmentField: string;
  counters: { intervalSeconds: number; gapToleranceIntervals: number };
}

/**
 * One unit of SLI evidence. A raw request is { total: 1, bad: 0|1 }; a metric
 * series or counter increase carries its aggregated counts. Attributes hold the
 * request fields or series labels that exclusion specifications inspect.
 */
export interface SliRecord {
  timestamp: number;
  attrs: Fields;
  total: number;
  bad: number;
}

export function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

export function burnRate(errorRate: number | null, objective: number) {
  return errorRate === null ? null : errorRate / (1 - objective);
}

export function round(value: number | null, digits = 6) {
  if (value === null || !Number.isFinite(value)) return value;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
