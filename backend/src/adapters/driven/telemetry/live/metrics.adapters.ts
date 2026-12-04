import type { Fields } from '../../../../domain/entities/audit-event.entity.js';
import type {
  Evidence,
  EvidenceResult,
  TimeWindow,
} from '../../../../domain/entities/observation.entity.js';
import type { MetricsQuery } from '../../../../domain/ports/driven/metrics-query.port.js';
import type { BoundedHttp } from './bounded-http.js';

const esc = (v: string) =>
  v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

export function selector(metric: string, labels: Record<string, string>) {
  if (!/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(metric))
    throw new Error('Invalid metric name');
  const parts = Object.entries(labels).map(([k, v]) => {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k))
      throw new Error('Invalid label name');
    return `${k}="${esc(v)}"`;
  });
  return `${metric}{${parts.join(',')}}`;
}

export function promql(metric: string, labels: Record<string, string>) {
  const sel = selector(metric, labels);
  return metric.endsWith('_total') || metric.endsWith('_count')
    ? `sum by (response_code, response_flags, reporter) (increase(${sel}[1m]))`
    : sel;
}

function seconds(iso: string) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw new Error('Invalid time window');
  return t / 1000;
}

interface PromRange {
  status: string;
  data?: {
    result: { metric: Record<string, string>; values: [number, string][] }[];
  };
  error?: string;
}

/** Primary metric path: PromQL range queries against Prometheus (or Mimir). */
export class PrometheusMetrics implements MetricsQuery {
  constructor(
    private readonly http: BoundedHttp,
    private readonly publicBase: string,
    private readonly maxPoints = 250,
  ) {}

  link(query: string, window: TimeWindow) {
    const range = Math.max(
      60,
      Math.round(seconds(window.end) - seconds(window.start)),
    );
    const u = new URL('/graph', this.publicBase);
    u.searchParams.set('g0.expr', query);
    u.searchParams.set('g0.tab', '0');
    u.searchParams.set('g0.range_input', `${range}s`);
    u.searchParams.set('g0.end_input', new Date(window.end).toISOString());
    return u.toString();
  }

  async queryMetrics(
    metric: string,
    labels: Record<string, string>,
    window: TimeWindow,
  ): Promise<EvidenceResult> {
    const query = promql(metric, labels);
    const start = seconds(window.start);
    const end = seconds(window.end);
    if (end <= start) throw new Error('Invalid time window');
    // Bounded query load: never ask for more than maxPoints samples per series.
    const step = Math.max(15, Math.ceil((end - start) / this.maxPoints));
    const body = await this.http.json<PromRange>('api/v1/query_range', {
      query,
      start: String(start),
      end: String(end),
      step: String(step),
    });
    if (body.status !== 'success')
      throw new Error(`prometheus: ${body.error ?? 'query failed'}`);
    const link = this.link(query, window);
    const records: Evidence[] = [];
    for (const series of body.data?.result ?? []) {
      const key = Object.entries(series.metric)
        .map(([k, v]) => `${k}=${v}`)
        .join(',');
      for (const [ts, value] of series.values)
        records.push({
          id: `prom:${metric}{${key}}@${ts}`,
          source: 'prometheus',
          timestamp: new Date(ts * 1000).toISOString(),
          attributes: { ...series.metric, metric, value: Number(value) },
          link,
        });
    }
    return {
      records,
      gaps: records.length ? [] : [`prometheus: no samples for ${query}`],
      servedBy: 'prometheus',
      query: { language: 'PromQL', text: query, link },
    };
  }
}

/** Parses the Prometheus text exposition format. */
export function parseExposition(text: string) {
  const out: { name: string; labels: Record<string, string>; value: number }[] =
    [];
  const line = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+(\S+)(?:\s+-?\d+)?$/;
  const label = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const m = line.exec(l);
    if (!m) continue;
    const labels: Record<string, string> = {};
    for (const [, k, v] of (m[2] ?? '').matchAll(label))
      labels[k] = v
        .replace(/\\n/g, '\n')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    const value = Number(m[3]);
    if (Number.isFinite(value)) out.push({ name: m[1], labels, value });
  }
  return out;
}

/**
 * Backup metric path: the collector's own Prometheus exporter, read directly so
 * it does not depend on the Prometheus server. Returns current counter values.
 */
export class CollectorExportMetrics implements MetricsQuery {
  constructor(private readonly http: BoundedHttp) {}

  async queryMetrics(
    metric: string,
    labels: Record<string, string>,
    window: TimeWindow,
  ): Promise<EvidenceResult> {
    const link = this.http.url('metrics');
    const now = new Date().toISOString();
    const records: Evidence[] = parseExposition(await this.http.text('metrics'))
      .filter(
        (s) =>
          s.name === metric &&
          Object.entries(labels).every(([k, v]) => s.labels[k] === v),
      )
      .map((s, i) => ({
        id: `collector:${metric}#${i}@${now}`,
        source: 'collector-export',
        timestamp: now,
        attributes: { ...(s.labels as Fields), metric, value: s.value },
        link,
      }));
    return {
      records,
      gaps: [
        `collector-export: instant counter values only; history for ${window.start} .. ${window.end} needs Prometheus`,
      ],
      servedBy: 'collector-export',
      query: { language: 'exposition', text: selector(metric, labels), link },
    };
  }
}

/** Primary then backup. Both failing puts the caller in read-only degraded mode. */
export class FailoverMetrics implements MetricsQuery {
  constructor(
    private readonly primary: MetricsQuery,
    private readonly backup: MetricsQuery,
  ) {}

  async queryMetrics(
    metric: string,
    labels: Record<string, string>,
    window: TimeWindow,
  ): Promise<EvidenceResult> {
    let primaryError: string;
    try {
      return await this.primary.queryMetrics(metric, labels, window);
    } catch (err) {
      primaryError = err instanceof Error ? err.message : 'failed';
    }
    try {
      const r = await this.backup.queryMetrics(metric, labels, window);
      return {
        ...r,
        gaps: [`primary metrics failed over: ${primaryError}`, ...r.gaps],
      };
    } catch (err) {
      throw new Error(
        `READ-ONLY degraded mode: both metric paths failed (primary: ${primaryError}; backup: ${err instanceof Error ? err.message : 'failed'})`,
      );
    }
  }
}
