import type { Fields, Json } from '../entities/audit-event.entity.js';
import { burnRate, ratio, round, type SliRecord } from './policy.js';

function label(v: Json): string {
  return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
}

export interface SegmentResult {
  key: string;
  total: number;
  bad: number;
  errorRate: number | null;
  burnRate: number | null;
  status: 'ok' | 'breaching' | 'insufficient-traffic';
}

/**
 * Per-segment SLI (merchant, route...). The low-traffic guard refuses to judge a
 * segment with fewer than `minRequests`, so one failure out of three never pages.
 */
export function segmentSli(
  records: SliRecord[],
  field: string,
  o: { objective: number; minRequests: number; pageBurn: number },
) {
  const groups = new Map<string, { total: number; bad: number }>();
  for (const r of records) {
    const raw = r.attrs[field];
    if (raw === undefined || raw === null) continue;
    const key = label(raw);
    const g = groups.get(key) ?? { total: 0, bad: 0 };
    g.total += r.total;
    g.bad += r.bad;
    groups.set(key, g);
  }
  const all = records.reduce(
    (t, r) => ({ total: t.total + r.total, bad: t.bad + r.bad }),
    { total: 0, bad: 0 },
  );
  const aggregateBurn = burnRate(ratio(all.bad, all.total), o.objective);
  const segments = [...groups].map(([key, g]): SegmentResult => {
    const rate = ratio(g.bad, g.total);
    const burn = burnRate(rate, o.objective);
    return {
      key,
      ...g,
      errorRate: round(rate),
      burnRate: round(burn, 4),
      status:
        g.total < o.minRequests
          ? 'insufficient-traffic'
          : burn !== null && burn >= o.pageBurn
            ? 'breaching'
            : 'ok',
    };
  });
  segments.sort((a, b) => (b.errorRate ?? 0) - (a.errorRate ?? 0));
  const aggregateHealthy = aggregateBurn === null || aggregateBurn < o.pageBurn;
  return {
    field,
    aggregateBurnRate: round(aggregateBurn, 4),
    segments,
    breaching: segments
      .filter((s) => s.status === 'breaching')
      .map((s) => s.key),
    /** Segments failing while the aggregate looks healthy. */
    hiddenInAggregate: aggregateHealthy
      ? segments.filter((s) => s.status === 'breaching').map((s) => s.key)
      : [],
    lowTraffic: segments
      .filter((s) => s.status === 'insufficient-traffic')
      .map((s) => s.key),
  };
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest-rank method.
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export function latencyOf(attrs: Fields): number | undefined {
  const v = attrs.latency_ms ?? attrs.duration_ms;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** Latency SLI: a request is bad when slower than the threshold. */
export function latencyRecords(records: SliRecord[], thresholdMs: number) {
  const out: SliRecord[] = [];
  for (const r of records) {
    const ms = latencyOf(r.attrs);
    if (ms === undefined) continue;
    out.push({ ...r, total: 1, bad: ms > thresholdMs ? 1 : 0 });
  }
  return out;
}

export function routeLatency(
  records: SliRecord[],
  o: { thresholdMs: number; minRequests: number },
) {
  const groups = new Map<string, number[]>();
  for (const r of records) {
    const ms = latencyOf(r.attrs);
    if (ms === undefined) continue;
    const route = label(r.attrs.route ?? 'unknown');
    const list = groups.get(route);
    if (list) list.push(ms);
    else groups.set(route, [ms]);
  }
  const routes = [...groups].map(([route, values]) => {
    const p99 = percentile(values, 0.99);
    return {
      route,
      requests: values.length,
      p50: percentile(values, 0.5),
      p99,
      slowFraction: round(
        values.filter((v) => v > o.thresholdMs).length / values.length,
      ),
      degraded:
        values.length >= o.minRequests && p99 !== null && p99 > o.thresholdMs,
    };
  });
  routes.sort((a, b) => a.route.localeCompare(b.route));
  return {
    routes,
    degradedRoutes: routes.filter((r) => r.degraded).map((r) => r.route),
  };
}
