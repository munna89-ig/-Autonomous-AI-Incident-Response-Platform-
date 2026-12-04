import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { RequestObservation } from '../entities/observation.entity.js';
import {
  normalizeAttributes,
  normalizeKind,
  normalizeService,
  str,
  type SpanKind,
} from './semconv.js';
import { isTraceId, parseTraceparent } from './traceparent.js';

/* ---------- Normalized evidence (output of the ACL below) ---------- */

export interface CSpan {
  id: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  service?: string;
  peerService?: string;
  kind: SpanKind;
  statusCode?: number;
  attributes: Fields;
}
export interface CLog {
  id: string;
  service?: string;
  traceId?: string;
  requestId?: string;
  message: string;
}
export interface CRequest {
  id: string;
  service?: string;
  traceId?: string;
  requestId?: string;
  traceparent?: string;
  bad: boolean;
}
export interface CExemplar {
  id: string;
  metric: string;
  traceId?: string;
  service?: string;
}
export interface CMetric {
  id: string;
  name: string;
  service?: string;
}

export interface CorrelationInput {
  requests: CRequest[];
  spans: CSpan[];
  logs: CLog[];
  exemplars: CExemplar[];
  metrics: CMetric[];
  /** Sources the caller could not query at all (outage, trimmed stats, ...). */
  unavailable?: string[];
}

export type GapKind =
  | 'evidence-unavailable'
  | 'failed-join'
  | 'broken-traceparent'
  | 'split-tail-sampling'
  | 'dropped-exemplar'
  | 'sampled-out'
  | 'semconv-normalized';

export interface EvidenceGap {
  kind: GapKind;
  source: string;
  count: number;
  sample: string[];
  detail: string;
}

/* ---------- ACL: raw fixture / backend payloads -> normalized evidence ---------- */

function isObject(v: Json | undefined): v is Fields {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function rows(value: Json | undefined): Fields[] {
  if (Array.isArray(value)) return value.filter(isObject);
  if (
    isObject(value) &&
    Array.isArray(value.columns) &&
    Array.isArray(value.rows)
  ) {
    const cols = value.columns.map(String);
    return value.rows
      .filter((r): r is Json[] => Array.isArray(r))
      .map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? null])));
  }
  return [];
}

const id = (prefix: string, i: number) =>
  `${prefix}-${String(i + 1).padStart(5, '0')}`;
const lowerHex = (v: Json | undefined) => str(v)?.toLowerCase();

export function normalizeSpan(raw: Fields, index: number) {
  const attrsIn = isObject(raw.attributes) ? raw.attributes : {};
  const { attributes, renamed } = normalizeAttributes({ ...attrsIn });
  const resource = isObject(raw.resource) ? raw.resource : {};
  const code = Number(
    attributes['http.response.status_code'] ??
      raw.status_code ??
      raw.http_status,
  );
  const span: CSpan = {
    id: str(raw.id) ?? id('SPAN', index),
    traceId: lowerHex(raw.trace_id ?? raw.traceId) ?? '',
    spanId: lowerHex(raw.span_id ?? raw.spanId) ?? '',
    parentSpanId: lowerHex(raw.parent_span_id ?? raw.parentSpanId) || undefined,
    service: normalizeService(
      raw.service ??
        raw.service_name ??
        resource['service.name'] ??
        attributes['service.name'],
    ),
    peerService: normalizeService(
      attributes['peer.service'] ??
        attributes['server.address'] ??
        raw.peer_service,
    ),
    kind: normalizeKind(raw.span_kind ?? raw.kind),
    statusCode: Number.isFinite(code) ? code : undefined,
    attributes,
  };
  return { span, renamed };
}

export function correlationInput(
  observations: RequestObservation[],
  evidence: Json,
  isBad: (o: Fields) => boolean,
): CorrelationInput & { renamed: string[] } {
  const ev = isObject(evidence) ? evidence : {};
  const renamed = new Set<string>();
  const spans = rows(ev.trace_spans ?? ev.spans).map((raw, i) => {
    const r = normalizeSpan(raw, i);
    r.renamed.forEach((k) => renamed.add(k));
    return r.span;
  });
  const logs = rows(ev.log_lines ?? ev.logs).map((raw, i): CLog => {
    const { attributes, renamed: rn } = normalizeAttributes(raw);
    rn.forEach((k) => renamed.add(k));
    return {
      id: str(raw.id) ?? id('LOG', i),
      service: normalizeService(
        attributes.service ?? attributes['service.name'],
      ),
      traceId: lowerHex(attributes.trace_id ?? attributes.traceId),
      requestId: str(attributes['http.request.header.x-request-id']),
      message: str(attributes.message ?? attributes.body) ?? '',
    };
  });
  const requests = observations.map((o): CRequest => {
    const { attributes, renamed: rn } = normalizeAttributes(o);
    rn.forEach((k) => renamed.add(k));
    return {
      id: o.id,
      service: normalizeService(
        attributes.service ?? attributes['service.name'],
      ),
      traceId: lowerHex(attributes.trace_id),
      requestId: str(attributes['http.request.header.x-request-id']),
      traceparent: str(attributes.traceparent),
      bad: isBad(o),
    };
  });
  const metrics: CMetric[] = [];
  const exemplars: CExemplar[] = [];
  rows(ev.metric_series).forEach((raw, i) => {
    const norm = isObject(raw.labels)
      ? normalizeAttributes(raw.labels)
      : { attributes: {}, renamed: [] };
    norm.renamed.forEach((k) => renamed.add(k));
    const labels = norm.attributes;
    const service = normalizeService(
      labels['peer.service'] ?? labels['service.name'] ?? labels.service,
    );
    const metricId = str(raw.id) ?? id('MET', i);
    metrics.push({ id: metricId, name: str(raw.name) ?? 'unknown', service });
    rows(raw.exemplars).forEach((e, j) =>
      exemplars.push({
        id: str(e.id) ?? `${metricId}/EXM-${j + 1}`,
        metric: str(raw.name) ?? 'unknown',
        traceId: lowerHex(e.trace_id ?? e.traceId),
        service,
      }),
    );
  });
  rows(ev.exemplars).forEach((e, i) =>
    exemplars.push({
      id: str(e.id) ?? id('EXM', i),
      metric: str(e.metric ?? e.name) ?? 'unknown',
      traceId: lowerHex(e.trace_id ?? e.traceId),
      service: normalizeService(e.service),
    }),
  );
  const unavailable = rows(ev.evidence_unavailable).map(
    (r) => str(r.source) ?? 'unknown',
  );
  return {
    requests,
    spans,
    logs,
    exemplars,
    metrics,
    unavailable,
    renamed: [...renamed],
  };
}

/* ---------- Correlate stage ---------- */

const SAMPLE = 10;

class Gaps {
  private map = new Map<string, EvidenceGap>();
  add(kind: GapKind, source: string, ref: string, detail: string) {
    const key = `${kind}|${source}|${detail}`;
    const g = this.map.get(key) ?? {
      kind,
      source,
      count: 0,
      sample: [],
      detail,
    };
    g.count++;
    if (g.sample.length < SAMPLE) g.sample.push(ref);
    this.map.set(key, g);
  }
  list() {
    return [...this.map.values()];
  }
}

export interface JoinGroup {
  traceId?: string;
  requestId?: string;
  requests: string[];
  spans: string[];
  logs: string[];
  exemplars: string[];
  joinedBy: string[];
}

export interface OrphanClientSpan {
  span: string;
  traceId: string;
  caller?: string;
  callee?: string;
  statusCode?: number;
  traceComplete: boolean;
  finding: string;
}

export function correlate(
  input: CorrelationInput,
  options: { maxGroups?: number } = {},
) {
  const gaps = new Gaps();
  for (const s of input.unavailable ?? [])
    gaps.add('evidence-unavailable', s, s, `${s} could not be queried`);
  if (!input.spans.length)
    gaps.add(
      'evidence-unavailable',
      'traces',
      '-',
      'no spans available (sampled out, trimmed or not exported)',
    );
  if (!input.logs.length)
    gaps.add('evidence-unavailable', 'logs', '-', 'no log lines available');
  if (!input.metrics.length)
    gaps.add(
      'evidence-unavailable',
      'metrics',
      '-',
      'no metric series available',
    );

  /* Index spans by trace. */
  const traces = new Map<string, CSpan[]>();
  for (const s of input.spans) {
    if (!isTraceId(s.traceId) || !/^[0-9a-f]{16}$/.test(s.spanId)) {
      gaps.add(
        'broken-traceparent',
        'traces',
        s.id,
        'span has an invalid trace or span id',
      );
      continue;
    }
    const list = traces.get(s.traceId);
    if (list) list.push(s);
    else traces.set(s.traceId, [s]);
  }

  const groups = new Map<string, JoinGroup>();
  const group = (
    traceId: string | undefined,
    requestId: string | undefined,
  ) => {
    const key = traceId ? `t:${traceId}` : `r:${requestId}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        traceId,
        requestId,
        requests: [],
        spans: [],
        logs: [],
        exemplars: [],
        joinedBy: [],
      };
      groups.set(key, g);
    }
    if (requestId && !g.requestId) g.requestId = requestId;
    return g;
  };
  const via = (g: JoinGroup, how: string) => {
    if (!g.joinedBy.includes(how)) g.joinedBy.push(how);
  };
  for (const [traceId, spans] of traces) {
    const g = group(traceId, undefined);
    g.spans.push(...spans.map((s) => s.id));
  }

  /* Requests: trace_id or traceparent, plus x-request-id. */
  const traceOfRequestId = new Map<string, string>();
  let requestsWithTrace = 0;
  let requestsJoined = 0;
  for (const r of input.requests) {
    let traceId = r.traceId;
    let sampled = true;
    if (r.traceparent) {
      const tp = parseTraceparent(r.traceparent);
      if (!tp.valid) {
        gaps.add('broken-traceparent', 'requests', r.id, tp.reason);
        traceId = traceId && isTraceId(traceId) ? traceId : undefined;
      } else {
        if (traceId && traceId !== tp.traceId)
          gaps.add(
            'broken-traceparent',
            'requests',
            r.id,
            'trace_id disagrees with traceparent',
          );
        traceId = tp.traceId;
        sampled = tp.sampled;
      }
    } else if (traceId && !isTraceId(traceId)) {
      gaps.add(
        'broken-traceparent',
        'requests',
        r.id,
        'trace_id is not 32 lower-case hex digits',
      );
      traceId = undefined;
    }
    if (!traceId && !r.requestId) continue;
    if (traceId) {
      requestsWithTrace++;
      if (r.requestId) traceOfRequestId.set(r.requestId, traceId);
      if (traces.has(traceId)) {
        requestsJoined++;
        const g = group(traceId, r.requestId);
        g.requests.push(r.id);
        via(g, 'trace_id');
      } else if (input.spans.length) {
        if (!sampled)
          gaps.add(
            'sampled-out',
            'traces',
            r.id,
            'trace not sampled at the head (flags=00)',
          );
        else
          gaps.add(
            'failed-join',
            'traces',
            r.id,
            r.bad
              ? 'error request has no trace although error traces are tail-sampled'
              : 'request trace not found (probabilistic sampling)',
          );
        group(traceId, r.requestId).requests.push(r.id);
      }
    } else group(undefined, r.requestId).requests.push(r.id);
  }

  /* Logs: trace_id first, then x-request-id. */
  for (const l of input.logs) {
    let traceId = l.traceId;
    if (traceId && !isTraceId(traceId)) {
      gaps.add('broken-traceparent', 'logs', l.id, 'log trace_id is malformed');
      traceId = undefined;
    }
    if (traceId) {
      const g = groups.get(`t:${traceId}`);
      if (g) {
        g.logs.push(l.id);
        via(g, 'trace_id');
        continue;
      }
    }
    if (l.requestId) {
      const t = traceOfRequestId.get(l.requestId);
      const g = groups.get(t ? `t:${t}` : `r:${l.requestId}`);
      if (g) {
        g.logs.push(l.id);
        via(g, 'x-request-id');
        continue;
      }
    }
    if (traceId || l.requestId)
      gaps.add(
        'failed-join',
        'logs',
        l.id,
        'log references a trace or request that is not in evidence',
      );
  }

  /* Exemplars link a metric sample to a trace. */
  for (const e of input.exemplars) {
    if (!e.traceId || !isTraceId(e.traceId)) {
      gaps.add(
        'dropped-exemplar',
        'metrics',
        e.id,
        'exemplar carries no valid trace_id',
      );
      continue;
    }
    const g = groups.get(`t:${e.traceId}`);
    if (!g || !g.spans.length) {
      gaps.add(
        'dropped-exemplar',
        'metrics',
        e.id,
        'exemplar trace not found in trace store',
      );
      continue;
    }
    g.exemplars.push(e.id);
    via(g, 'exemplar');
  }

  /* Trace structure: orphan CLIENT spans are positive evidence; missing parents are sampler splits. */
  const orphans: OrphanClientSpan[] = [];
  for (const [traceId, spans] of traces) {
    const ids = new Set(spans.map((s) => s.spanId));
    const missingParent = spans.filter(
      (s) => s.parentSpanId && !ids.has(s.parentSpanId),
    );
    for (const s of missingParent)
      gaps.add(
        'split-tail-sampling',
        'traces',
        s.id,
        'span parent missing: trace split across collector instances or partially sampled',
      );
    for (const c of spans) {
      if (c.kind !== 'CLIENT') continue;
      const served = spans.some(
        (s) => s.kind === 'SERVER' && s.parentSpanId === c.spanId,
      );
      if (served) continue;
      orphans.push({
        span: c.id,
        traceId,
        caller: c.service,
        callee: c.peerService,
        statusCode: c.statusCode,
        traceComplete: missingParent.length === 0,
        finding: `${c.service ?? 'caller'} CLIENT span to ${c.peerService ?? 'upstream'} has no SERVER span: the request never reached ${c.peerService ?? 'the server'}`,
      });
    }
  }

  /* Normalized label join: which services appear in each signal. */
  const services = new Map<
    string,
    { metrics: number; spans: number; logs: number; requests: number }
  >();
  const bump = (
    s: string | undefined,
    k: 'metrics' | 'spans' | 'logs' | 'requests',
  ) => {
    if (!s) return;
    const e = services.get(s) ?? { metrics: 0, spans: 0, logs: 0, requests: 0 };
    e[k]++;
    services.set(s, e);
  };
  input.metrics.forEach((m) => bump(m.service, 'metrics'));
  input.spans.forEach((s) => {
    bump(s.service, 'spans');
    if (s.kind === 'CLIENT' && s.peerService) bump(s.peerService, 'spans');
  });
  input.logs.forEach((l) => bump(l.service, 'logs'));
  input.requests.forEach((r) => bump(r.service, 'requests'));

  const joined = [...groups.values()].filter(
    (g) =>
      [g.requests, g.spans, g.logs, g.exemplars].filter((x) => x.length)
        .length > 1,
  );
  const max = options.maxGroups ?? 50;
  return {
    stats: {
      requests: input.requests.length,
      spans: input.spans.length,
      traces: traces.size,
      logs: input.logs.length,
      exemplars: input.exemplars.length,
      metrics: input.metrics.length,
      requestsWithTrace,
      requestsJoinedToTrace: requestsJoined,
      joinedGroups: joined.length,
      orphanClientSpans: orphans.length,
    },
    groups: joined.slice(0, max),
    groupsTruncated: joined.length > max,
    orphanClientSpans: orphans,
    labelJoin: Object.fromEntries(
      [...services].sort(([a], [b]) => a.localeCompare(b)),
    ),
    gaps: gaps.list(),
  };
}

export type CorrelationReport = ReturnType<typeof correlate>;
