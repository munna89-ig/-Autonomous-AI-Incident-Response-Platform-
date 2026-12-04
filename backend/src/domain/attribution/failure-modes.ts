import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { RequestObservation } from '../entities/observation.entity.js';
import { normalizeService, str } from '../correlation/semconv.js';
import { instant, isObject, num, rowId, rows, windowStart } from './rows.js';

/**
 * R2: every 5xx / 429 is classified by Envoy RESPONSE_FLAGS x reporter.
 * A mesh-generated failure is reported only by the caller's sidecar
 * (reporter=source): the request never reached the destination. A genuine
 * upstream failure is reported by both sidecars.
 */
export type FailureMode =
  'UO' | 'UC' | 'UH' | 'UT' | 'RL' | 'URX' | 'upstream-5xx' | 'mesh-other';

export const MODE_LABELS: Record<FailureMode, string> = {
  UO: 'upstream overflow (UO): connection pool / pending queue full',
  UC: 'upstream connection termination (UC)',
  UH: 'no healthy upstream, outlier host ejection (UH)',
  UT: 'upstream request timeout, deadline exceeded (UT, 504)',
  RL: 'local rate limited (RL, 429)',
  URX: 'upstream retry limit exceeded (URX)',
  'upstream-5xx': 'genuine upstream 5xx (no response flag)',
  'mesh-other': 'other mesh response flag',
};

export type Reporter = 'source' | 'destination' | 'unknown';

export function parseFlags(raw: Json | undefined): string[] {
  const s = str(raw);
  if (!s || s === '-') return [];
  return s
    .split(/[,|]/)
    .map((f) => f.trim().toUpperCase())
    .filter(Boolean);
}

export function classify(
  code: number,
  flags: string[],
  reporter: Reporter,
): FailureMode | undefined {
  if (code !== 429 && code < 500) return undefined;
  if (code === 429 || flags.includes('RL')) return 'RL';
  if (flags.includes('UO')) return 'UO';
  if (flags.includes('URX')) return 'URX';
  if (flags.includes('UT') || (code === 504 && reporter === 'source'))
    return 'UT';
  if (flags.includes('UH')) return 'UH';
  if (flags.includes('UC')) return 'UC';
  if (flags.length) return 'mesh-other';
  return 'upstream-5xx';
}

function reporterOf(v: Json | undefined): Reporter {
  const s = str(v)?.toLowerCase();
  if (s === 'source' || s === 'client' || s === 'outbound') return 'source';
  if (s === 'destination' || s === 'server' || s === 'inbound')
    return 'destination';
  return 'unknown';
}

/** `outbound|8080||ledger-service.payments.svc.cluster.local` -> ledger-service */
export function clusterService(v: Json | undefined) {
  const s = str(v);
  if (!s) return undefined;
  const host = s.includes('|') ? s.split('|').at(-1) : s;
  return normalizeService(host);
}

export interface FailureRecord {
  id: string;
  kind: 'metric' | 'log' | 'request';
  source?: string;
  destination?: string;
  reporter: Reporter;
  code: number;
  flags: string[];
  mode: FailureMode;
  count: number;
  at?: number;
}

export interface TrafficTotal {
  destination: string;
  reporter: Reporter;
  total: number;
}

export interface EnvoyCounter {
  id: string;
  name: string;
  service?: string;
  value: number;
}

const ENVOY_LOG =
  /"(?:[A-Z]+) ([^\s"]+)[^"]*"\s+(\d{3})\s+([A-Z]{2,3}(?:,[A-Z]{2,3})*|-)\s/;
const CLUSTER = /\b(outbound|inbound)\|\d*\|[^|\s]*\|([^\s"]+)/;

/** Istio default TEXT access log line -> code, flags, direction, route. */
export function parseAccessLog(message: string) {
  const m = ENVOY_LOG.exec(message);
  if (!m) return undefined;
  const c = CLUSTER.exec(message);
  return {
    route: m[1],
    code: Number(m[2]),
    flags: parseFlags(m[3]),
    direction: c?.[1] as 'outbound' | 'inbound' | undefined,
    host: c ? normalizeService(c[2]) : undefined,
  };
}

const REQUEST_METRICS = new Set([
  'istio_requests_total',
  'requests_total',
  'http_requests_total',
]);

function destinationOf(l: Fields) {
  return normalizeService(
    l.destination_service_name ??
      l.destination_service ??
      l.destination_workload ??
      l.destination_app ??
      l['peer.service'] ??
      l.upstream_service,
  );
}
function sourceOf(l: Fields) {
  return normalizeService(
    l.source_workload ?? l.source_app ?? l['service.name'] ?? l.caller,
  );
}

/** ACL: metric series, Envoy access logs and request rows -> failure records. */
export function failureEvidence(
  observations: RequestObservation[],
  evidence: Json,
) {
  const ev = isObject(evidence) ? evidence : {};
  const base = windowStart(evidence);
  const metrics: FailureRecord[] = [];
  const logs: FailureRecord[] = [];
  const requests: FailureRecord[] = [];
  const totals: TrafficTotal[] = [];
  const counters: EnvoyCounter[] = [];

  rows(ev.metric_series).forEach((raw, i) => {
    const id = str(raw.id) ?? rowId('MET', i);
    const name = str(raw.name);
    const value = num(raw.value);
    const labels = isObject(raw.labels) ? raw.labels : {};
    if (!name || value === undefined) return;
    if (name.startsWith('upstream_') || name.startsWith('envoy_')) {
      counters.push({
        id,
        name: name.replace(/^envoy_cluster_/, ''),
        service: clusterService(
          labels.cluster_name ?? labels.cluster ?? labels.upstream_cluster,
        ),
        value,
      });
      return;
    }
    if (!REQUEST_METRICS.has(name)) return;
    const destination = destinationOf(labels);
    const reporter = reporterOf(labels.reporter);
    if (destination) totals.push({ destination, reporter, total: value });
    const code = num(labels.response_code ?? labels.status_code);
    if (code === undefined) return;
    const flags = parseFlags(labels.response_flags);
    const mode = classify(code, flags, reporter);
    if (!mode || value <= 0) return;
    metrics.push({
      id,
      kind: 'metric',
      source: sourceOf(labels),
      destination,
      reporter,
      code,
      flags,
      mode,
      count: value,
      at: instant(raw.window_start ?? raw.timestamp, base),
    });
  });

  rows(ev.log_lines ?? ev.logs).forEach((raw, i) => {
    const id = str(raw.id) ?? rowId('LOG', i);
    const service = normalizeService(raw.service ?? raw['service.name']);
    const message = str(raw.message ?? raw.body) ?? '';
    const parsed = parseAccessLog(message);
    const code =
      parsed?.code ?? num(raw.response_code ?? raw.status_code ?? raw.status);
    if (code === undefined) return;
    const flags = parsed
      ? parsed.flags
      : parseFlags(raw.response_flags ?? raw.RESPONSE_FLAGS);
    const reporter: Reporter =
      parsed?.direction === 'outbound'
        ? 'source'
        : parsed?.direction === 'inbound'
          ? 'destination'
          : reporterOf(raw.reporter);
    const mode = classify(code, flags, reporter);
    if (!mode) return;
    logs.push({
      id,
      kind: 'log',
      source: reporter === 'source' ? service : sourceOf(raw),
      destination:
        reporter === 'destination'
          ? service
          : (parsed?.host ?? clusterService(raw.upstream_cluster)),
      reporter,
      code,
      flags,
      mode,
      count: 1,
      at: instant(raw.timestamp, base),
    });
  });

  for (const o of observations) {
    const destination = destinationOf(o);
    if (!destination) continue;
    const code = num(o.response_code ?? o.status_code);
    if (code === undefined) continue;
    const reporter = reporterOf(o.reporter);
    const flags = parseFlags(o.response_flags);
    const mode = classify(code, flags, reporter);
    if (!mode) continue;
    requests.push({
      id: o.id,
      kind: 'request',
      source: sourceOf(o),
      destination,
      reporter,
      code,
      flags,
      mode,
      count: 1,
      at: Date.parse(o.timestamp),
    });
  }
  return { metrics, logs, requests, totals, counters };
}

export type FailureEvidence = ReturnType<typeof failureEvidence>;

export interface DestinationProfile {
  service: string;
  failures: number;
  byMode: Partial<Record<FailureMode, number>>;
  byReporter: Record<Reporter, number>;
  /** Mesh-flagged failures seen only by the caller's sidecar. */
  meshAtSourceOnly: number;
  /** Genuine 5xx seen by the destination's own sidecar (and therefore by both). */
  genuineAtBothReporters: number;
  /** Failing requests counted once, whichever sidecar reported them. */
  distinct: number;
  /** Failures of this service's own outbound calls. */
  outboundFailures: number;
  /** Set when this service only relays failures of a dependency it calls. */
  propagatedFrom?: string;
  /** Genuine errors not explained by failing outbound calls. */
  ownGenuine: number;
  callers: string[];
  internalErrorRate: number | null;
  finding: string;
}

const SAMPLE = 5;

/** Summarises failures per destination using the strongest available basis. */
export function failureProfile(ev: FailureEvidence) {
  const basis = ev.metrics.length
    ? 'metric_series'
    : ev.logs.length
      ? 'log_lines'
      : ev.requests.length
        ? 'request_observations'
        : 'none';
  const counted =
    basis === 'metric_series'
      ? ev.metrics
      : basis === 'log_lines'
        ? ev.logs
        : ev.requests;
  const total = counted.reduce((n, r) => n + r.count, 0);

  const byMode = new Map<FailureMode, number>();
  const dests = new Map<string, DestinationProfile>();
  for (const r of counted) {
    byMode.set(r.mode, (byMode.get(r.mode) ?? 0) + r.count);
    const key = r.destination ?? 'unknown';
    const d = dests.get(key) ?? {
      service: key,
      failures: 0,
      byMode: {},
      byReporter: { source: 0, destination: 0, unknown: 0 },
      meshAtSourceOnly: 0,
      genuineAtBothReporters: 0,
      distinct: 0,
      outboundFailures: 0,
      ownGenuine: 0,
      callers: [],
      internalErrorRate: null,
      finding: '',
    };
    d.failures += r.count;
    d.byMode[r.mode] = (d.byMode[r.mode] ?? 0) + r.count;
    d.byReporter[r.reporter] += r.count;
    if (r.source && !d.callers.includes(r.source)) d.callers.push(r.source);
    dests.set(key, d);
  }
  for (const d of dests.values()) {
    d.genuineAtBothReporters = counted
      .filter(
        (r) =>
          (r.destination ?? 'unknown') === d.service &&
          r.mode === 'upstream-5xx' &&
          r.reporter === 'destination',
      )
      .reduce((n, r) => n + r.count, 0);
    d.meshAtSourceOnly = counted
      .filter(
        (r) =>
          (r.destination ?? 'unknown') === d.service &&
          r.mode !== 'upstream-5xx' &&
          r.reporter === 'source',
      )
      .reduce((n, r) => n + r.count, 0);
    const sourceTotal = ev.totals
      .filter((t) => t.destination === d.service && t.reporter === 'source')
      .reduce((n, t) => n + t.total, 0);
    const sourceFailures = d.byReporter.source;
    d.internalErrorRate =
      sourceTotal > 0 ? round(sourceFailures / sourceTotal) : null;
    d.distinct =
      Math.max(d.byReporter.source, d.byReporter.destination) +
      d.byReporter.unknown;
    d.outboundFailures = counted
      .filter((r) => r.source === d.service && r.reporter !== 'destination')
      .reduce((n, r) => n + r.count, 0);
  }
  for (const d of dests.values()) {
    const upstream = [...dests.values()].find(
      (o) => o !== d && o.callers.includes(d.service) && d.outboundFailures > 0,
    );
    if (upstream) d.propagatedFrom = upstream.service;
    d.ownGenuine = Math.max(
      0,
      d.genuineAtBothReporters - (upstream ? d.outboundFailures : 0),
    );
    const top = Object.entries(d.byMode).sort((a, b) => b[1] - a[1])[0] as
      [FailureMode, number] | undefined;
    d.finding = !top
      ? 'no failures'
      : d.propagatedFrom && d.ownGenuine === 0
        ? `${d.service} returns ${d.failures} errors only because its calls to ${d.propagatedFrom} fail (${d.outboundFailures}); it is a victim, not the cause`
        : d.meshAtSourceOnly > 0 && d.genuineAtBothReporters === 0
          ? `${d.meshAtSourceOnly} ${top[0]} failures reported only at reporter=source: the mesh rejected requests before ${d.service} saw them (${d.service} is not broken; callers are victims)`
          : d.genuineAtBothReporters > 0 && d.meshAtSourceOnly === 0
            ? `${d.genuineAtBothReporters} genuine 5xx reported at both reporters: ${d.service} itself returned errors (mesh config not implicated)`
            : `mixed: ${d.meshAtSourceOnly} mesh-flagged at source, ${d.genuineAtBothReporters} genuine at destination`;
  }

  // Root destinations first: a service that only relays a dependency's failures is a victim.
  const destinations = [...dests.values()].sort(
    (a, b) =>
      Number(!!a.propagatedFrom && a.ownGenuine === 0) -
        Number(!!b.propagatedFrom && b.ownGenuine === 0) ||
      b.distinct - a.distinct,
  );
  const rootFailures = destinations
    .filter((d) => !(d.propagatedFrom && d.ownGenuine === 0))
    .reduce((n, d) => n + d.distinct, 0);
  const modes = [...byMode.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([mode, count]) => ({
      mode,
      label: MODE_LABELS[mode],
      count,
      share: round(count / (total || 1)),
    }));
  const top = destinations[0];
  const topMode = top
    ? (Object.entries(top.byMode).sort((a, b) => b[1] - a[1])[0] as [
        FailureMode,
        number,
      ])
    : undefined;
  return {
    basis,
    /** Classified failure records (each sidecar's report counted). */
    classifiedRecords: total,
    /** Distinct failing requests at root (non-victim) destinations. */
    totalFailures: rootFailures,
    modes,
    destinations,
    counters: ev.counters,
    dominant:
      top && topMode
        ? {
            destination: top.service,
            mode: topMode[0],
            share: round(topMode[1] / (top.failures || 1)),
          }
        : null,
  };
}

export type FailureProfile = ReturnType<typeof failureProfile>;

/** Concrete evidence ids for a destination and set of modes, across every basis. */
export function citeFailures(
  ev: FailureEvidence,
  destination: string,
  modes: FailureMode[],
) {
  const pick = (list: FailureRecord[]) =>
    list
      .filter((r) => r.destination === destination && modes.includes(r.mode))
      .slice(0, SAMPLE)
      .map((r) => r.id);
  return {
    metrics: pick(ev.metrics),
    logs: pick(ev.logs),
    requests: pick(ev.requests),
  };
}

function round(v: number, digits = 6) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
