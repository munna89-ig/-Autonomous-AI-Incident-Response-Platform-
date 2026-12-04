import type {
  Fields,
  Json,
} from '../../../../domain/entities/audit-event.entity.js';
import type {
  Evidence,
  EvidenceResult,
  TimeWindow,
} from '../../../../domain/entities/observation.entity.js';
import type { LogQuery } from '../../../../domain/ports/driven/log-query.port.js';
import type { TraceQuery } from '../../../../domain/ports/driven/trace-query.port.js';
import type { ProbeResult } from '../../../../domain/correlation/collect-health.js';
import type { TelemetryProbe } from '../../../../domain/ports/driven/telemetry-probe.port.js';
import { linkUrl, type BoundedHttp } from './bounded-http.js';

const ns = (iso: string) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw new Error('Invalid time window');
  return BigInt(t) * 1_000_000n;
};

export function logql(service: string) {
  if (!/^[a-zA-Z0-9._-]+$/.test(service))
    throw new Error('Invalid service name');
  return `{service_name="${service}"}`;
}

interface LokiRange {
  status: string;
  data?: {
    result: {
      stream: Record<string, string>;
      values: [string, string, Record<string, string>?][];
    }[];
  };
}

/** LogQL over Loki. Line count is capped by `limit`. */
export class LokiLogs implements LogQuery {
  constructor(
    private readonly http: BoundedHttp,
    private readonly publicBase = http.baseUrl,
    private readonly limit = 500,
  ) {}

  async queryLogs(
    service: string,
    window: TimeWindow,
  ): Promise<EvidenceResult> {
    const query = logql(service);
    const params = {
      query,
      start: String(ns(window.start)),
      end: String(ns(window.end)),
      limit: String(this.limit),
      direction: 'backward',
    };
    const link = linkUrl(this.publicBase, 'loki/api/v1/query_range', params);
    const body = await this.http.json<LokiRange>(
      'loki/api/v1/query_range',
      params,
    );
    if (body.status !== 'success') throw new Error('loki: query failed');
    const records: Evidence[] = [];
    for (const stream of body.data?.result ?? [])
      for (const [ts, line, meta] of stream.values) {
        const traceId =
          meta?.trace_id ?? /trace_id[=:"\s]+([0-9a-f]{32})/i.exec(line)?.[1];
        records.push({
          id: `loki:${ts}:${records.length}`,
          source: 'loki',
          timestamp: new Date(Number(BigInt(ts) / 1_000_000n)).toISOString(),
          attributes: {
            ...stream.stream,
            ...meta,
            message: line,
            ...(traceId ? { trace_id: traceId } : {}),
          },
          link,
        });
      }
    return {
      records,
      gaps:
        records.length >= this.limit
          ? [`loki: result capped at ${this.limit} lines`]
          : [],
      servedBy: 'loki',
      query: { language: 'LogQL', text: query, link },
    };
  }
}

const nanos = (v: Json | undefined) =>
  typeof v === 'string' || typeof v === 'number' ? BigInt(v) : 0n;

function hexId(v: Json | undefined) {
  if (typeof v !== 'string' || !v) return '';
  if (/^[0-9a-f]+$/i.test(v)) return v.toLowerCase();
  return Buffer.from(v, 'base64').toString('hex');
}

function otlpAttrs(list: Json | undefined): Fields {
  const out: Fields = {};
  if (!Array.isArray(list)) return out;
  for (const a of list) {
    if (
      !a ||
      typeof a !== 'object' ||
      Array.isArray(a) ||
      typeof a.key !== 'string'
    )
      continue;
    const v = a.value;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner =
        v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue ?? null;
      out[a.key] =
        typeof inner === 'string' &&
        /^-?\d+$/.test(inner) &&
        v.intValue !== undefined
          ? Number(inner)
          : inner;
    }
  }
  return out;
}

/** TraceQL search and trace-by-id over Tempo. */
export class TempoTraces implements TraceQuery {
  constructor(
    private readonly http: BoundedHttp,
    private readonly publicBase = http.baseUrl,
    private readonly limit = 20,
  ) {}

  async getTrace(traceId: string): Promise<EvidenceResult> {
    if (!/^[0-9a-f]{32}$/.test(traceId)) throw new Error('Invalid trace id');
    const link = linkUrl(this.publicBase, `api/traces/${traceId}`);
    let body: Fields;
    try {
      body = await this.http.json<Fields>(`api/traces/${traceId}`);
    } catch (err) {
      if (err instanceof Error && /HTTP 404/.test(err.message))
        return {
          records: [],
          gaps: [
            `tempo: trace ${traceId} not found (sampled out or not exported)`,
          ],
          servedBy: 'tempo',
        };
      throw err;
    }
    const batches = (body.batches ??
      (body.trace as Fields | undefined)?.resourceSpans ??
      []) as Json[];
    const records: Evidence[] = [];
    for (const b of batches) {
      if (!b || typeof b !== 'object' || Array.isArray(b)) continue;
      const resource = otlpAttrs(
        (b.resource as Fields | undefined)?.attributes,
      );
      const scopes = (b.scopeSpans ??
        b.instrumentationLibrarySpans ??
        []) as Json[];
      for (const scope of scopes) {
        if (!scope || typeof scope !== 'object' || Array.isArray(scope))
          continue;
        for (const s of (scope.spans ?? []) as Fields[]) {
          const spanId = hexId(s.spanId);
          records.push({
            id: `tempo:${traceId}:${spanId}`,
            source: 'tempo',
            timestamp: new Date(
              Number(nanos(s.startTimeUnixNano) / 1_000_000n),
            ).toISOString(),
            attributes: {
              trace_id: traceId,
              span_id: spanId,
              parent_span_id: hexId(s.parentSpanId),
              name: s.name ?? null,
              kind: s.kind ?? null,
              service: resource['service.name'] ?? null,
              attributes: otlpAttrs(s.attributes),
            },
            link,
          });
        }
      }
    }
    return {
      records,
      gaps: [],
      servedBy: 'tempo',
      query: { language: 'trace-by-id', text: traceId, link },
    };
  }

  async searchTraces(
    traceql: string,
    window: TimeWindow,
  ): Promise<EvidenceResult> {
    const params = {
      q: traceql,
      start: String(Math.floor(Date.parse(window.start) / 1000)),
      end: String(Math.ceil(Date.parse(window.end) / 1000)),
      limit: String(this.limit),
    };
    const link = linkUrl(this.publicBase, 'api/search', params);
    const body = await this.http.json<{ traces?: Fields[] }>(
      'api/search',
      params,
    );
    const records: Evidence[] = (body.traces ?? []).map((t) => {
      const tid = typeof t.traceID === 'string' ? t.traceID : '';
      return {
        id: `tempo:${tid}`,
        source: 'tempo',
        timestamp: new Date(
          Number(nanos(t.startTimeUnixNano) / 1_000_000n),
        ).toISOString(),
        attributes: {
          trace_id: tid,
          root_service: t.rootServiceName ?? null,
          root_name: t.rootTraceName ?? null,
          duration_ms: t.durationMs ?? null,
        },
        link: linkUrl(this.publicBase, `api/traces/${tid}`),
      };
    });
    return {
      records,
      gaps: records.length
        ? []
        : ['tempo: no traces matched (1% sampling may have dropped them)'],
      servedBy: 'tempo',
      query: { language: 'TraceQL', text: traceql, link },
    };
  }
}

/** Readiness of each backend. Uses its own fetch so open breakers do not hide recovery. */
export class HttpTelemetryProbe implements TelemetryProbe {
  constructor(
    private readonly targets: Record<string, string>,
    private readonly timeoutMs = 2000,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  probe(): Promise<ProbeResult[]> {
    return Promise.all(
      Object.entries(this.targets).map(async ([source, url]) => {
        try {
          const res = await this.fetcher(url, {
            signal: AbortSignal.timeout(this.timeoutMs),
          });
          return {
            source,
            ok: res.ok,
            detail: res.ok ? undefined : `HTTP ${res.status}`,
          };
        } catch (err) {
          return {
            source,
            ok: false,
            detail: err instanceof Error ? err.message : 'unreachable',
          };
        }
      }),
    );
  }
}
