import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { RequestObservation } from '../entities/observation.entity.js';
import type { CounterSample } from './counters.js';
import { isBad } from './exclusions.js';
import type { SliRecord } from './policy.js';

/**
 * Anti-corruption layer for SLI evidence: validates the request table, metric
 * series and cumulative counters stored with a fixture and turns them into
 * SliRecords. Malformed entries are reported, never silently counted.
 */

function isObject(v: Json | undefined): v is Fields {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function instant(v: Json | undefined, base?: number): number | undefined {
  if (typeof v === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  if (typeof v === 'number' && Number.isFinite(v) && base !== undefined)
    return base + v * 1000;
  return undefined;
}

export function requestRecords(observations: RequestObservation[]) {
  const records: SliRecord[] = [];
  const rejected: string[] = [];
  for (const o of observations) {
    const t = Date.parse(o.timestamp);
    if (!Number.isFinite(t)) {
      rejected.push(o.id);
      continue;
    }
    records.push({ timestamp: t, attrs: o, total: 1, bad: isBad(o) ? 1 : 0 });
  }
  return { records, rejected };
}

/** Rows from either an array of objects or a compact {columns, rows} table. */
function rowsOf(value: Json | undefined): Fields[] | undefined {
  if (Array.isArray(value)) return value.filter(isObject);
  if (
    isObject(value) &&
    Array.isArray(value.columns) &&
    Array.isArray(value.rows)
  ) {
    const cols = value.columns.map(String);
    return value.rows
      .filter((r): r is Json[] => Array.isArray(r) && r.length === cols.length)
      .map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
  }
  return undefined;
}

function windowStart(evidence: Json): number | undefined {
  return isObject(evidence) && isObject(evidence.window)
    ? instant(evidence.window.start)
    : undefined;
}

export const REQUEST_METRICS = new Set([
  'istio_requests_total',
  'requests_total',
  'http_requests_total',
  'http_server_request_count',
]);

export function metricSeries(evidence: Json) {
  const rows = isObject(evidence) ? rowsOf(evidence.metric_series) : undefined;
  const base = windowStart(evidence);
  const requests: SliRecord[] = [];
  const envoy: Record<string, number> = {};
  let rejected = 0;
  for (const row of rows ?? []) {
    const labels = isObject(row.labels) ? row.labels : {};
    const value = row.value;
    const t = instant(row.window_start ?? row.timestamp, base);
    if (
      typeof row.name !== 'string' ||
      typeof value !== 'number' ||
      value < 0
    ) {
      rejected++;
      continue;
    }
    if (row.name.startsWith('upstream_') || row.name.startsWith('envoy_')) {
      envoy[row.name] = (envoy[row.name] ?? 0) + value;
      continue;
    }
    if (!REQUEST_METRICS.has(row.name)) continue;
    if (t === undefined) {
      rejected++;
      continue;
    }
    requests.push({
      timestamp: t,
      attrs: labels,
      total: value,
      bad: isBad(labels) ? value : 0,
    });
  }
  return { present: rows !== undefined, requests, envoy, rejected };
}

export function counterSamples(evidence: Json) {
  const rows = isObject(evidence)
    ? rowsOf(evidence.counter_samples ?? evidence.counters)
    : undefined;
  const base = windowStart(evidence);
  const samples: CounterSample[] = [];
  let rejected = 0;
  for (const row of rows ?? []) {
    const t = instant(row.timestamp, base);
    const { timestamp: _t, total, bad, labels, ...rest } = row;
    if (
      t === undefined ||
      typeof total !== 'number' ||
      typeof bad !== 'number'
    ) {
      rejected++;
      continue;
    }
    samples.push({
      timestamp: t,
      labels: isObject(labels) ? labels : rest,
      total,
      bad,
    });
  }
  return { present: rows !== undefined, samples, rejected };
}
