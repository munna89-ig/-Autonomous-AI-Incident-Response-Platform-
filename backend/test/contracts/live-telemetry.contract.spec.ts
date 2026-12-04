import { describe, expect, it, vi } from 'vitest';
import {
  BoundedHttp,
  BulkheadFullError,
  CircuitOpenError,
  DEFAULT_HTTP,
} from '../../src/adapters/driven/telemetry/live/bounded-http.js';
import {
  CollectorExportMetrics,
  FailoverMetrics,
  parseExposition,
  PrometheusMetrics,
  promql,
} from '../../src/adapters/driven/telemetry/live/metrics.adapters.js';
import {
  HttpTelemetryProbe,
  LokiLogs,
  TempoTraces,
} from '../../src/adapters/driven/telemetry/live/logs-traces.adapters.js';

const window = { start: '2026-12-03T02:00:00Z', end: '2026-12-03T02:05:00Z' };
const fast = { ...DEFAULT_HTTP, minIntervalMs: 0 };

function fake(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push(url);
    const route = Object.keys(routes).find((k) => url.includes(k));
    if (!route) throw new TypeError('fetch failed');
    return routes[route]();
  });
  return { fetcher: fn as unknown as typeof fetch, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe('PromQL adapter', () => {
  it('builds a bounded range query and links every record to a real Prometheus graph', async () => {
    const { fetcher, calls } = fake({
      'api/v1/query_range': () =>
        json({
          status: 'success',
          data: {
            result: [
              {
                metric: { response_code: '503', response_flags: 'UO' },
                values: [[1764705600, '142']],
              },
            ],
          },
        }),
    });
    const prom = new PrometheusMetrics(
      new BoundedHttp('prometheus', 'http://prometheus:9090', fast, fetcher),
      'http://localhost:9090',
    );
    const r = await prom.queryMetrics(
      'istio_requests_total',
      { destination_service_name: 'ledger-service' },
      window,
    );
    const sent = new URL(calls[0]);
    expect(sent.searchParams.get('query')).toBe(
      'sum by (response_code, response_flags, reporter) (increase(istio_requests_total{destination_service_name="ledger-service"}[1m]))',
    );
    expect(sent.searchParams.get('step')).toBe('15');
    expect(r.records[0].attributes).toMatchObject({
      response_flags: 'UO',
      value: 142,
    });
    expect(r.records[0].link).toMatch(
      /^http:\/\/localhost:9090\/graph\?g0\.expr=/,
    );
    expect(r.query?.language).toBe('PromQL');
  });

  it('escapes label values and rejects unsafe names', () => {
    expect(promql('up', { job: 'a"b' })).toBe('up{job="a\\"b"}');
    expect(() => promql('up}or{', {})).toThrow(/metric/);
  });
});

describe('metric failover', () => {
  const exposition = [
    '# TYPE istio_requests_total counter',
    'istio_requests_total{destination_service_name="ledger-service",response_code="503"} 4260',
    'istio_requests_total{destination_service_name="kyc-service",response_code="200"} 10',
  ].join('\n');

  it('falls back to the collector export when Prometheus is down', async () => {
    const { fetcher } = fake({
      'otel:8889/metrics': () => new Response(exposition),
    });
    const m = new FailoverMetrics(
      new PrometheusMetrics(
        new BoundedHttp('prometheus', 'http://prometheus:9090', fast, fetcher),
        'http://localhost:9090',
      ),
      new CollectorExportMetrics(
        new BoundedHttp('collector-export', 'http://otel:8889', fast, fetcher),
      ),
    );
    const r = await m.queryMetrics(
      'istio_requests_total',
      { destination_service_name: 'ledger-service' },
      window,
    );
    expect(r.servedBy).toBe('collector-export');
    expect(r.records).toHaveLength(1);
    expect(r.records[0].attributes.value).toBe(4260);
    expect(r.gaps[0]).toMatch(/^primary metrics failed over: fetch failed/);
  });

  it('enters read-only degraded mode when both paths fail', async () => {
    const { fetcher } = fake({});
    const m = new FailoverMetrics(
      new PrometheusMetrics(
        new BoundedHttp('prometheus', 'http://p', fast, fetcher),
        'http://p',
      ),
      new CollectorExportMetrics(
        new BoundedHttp('collector-export', 'http://c', fast, fetcher),
      ),
    );
    await expect(m.queryMetrics('up', {}, window)).rejects.toThrow(
      /^READ-ONLY degraded mode/,
    );
  });

  it('parses the exposition format', () => {
    expect(parseExposition('a{x="1\\"2"} 3 1700000000\nb 4\n# c 5')).toEqual([
      { name: 'a', labels: { x: '1"2' }, value: 3 },
      { name: 'b', labels: {}, value: 4 },
    ]);
  });
});

describe('bounded HTTP', () => {
  it('opens the circuit after repeated failures and stops calling the backend', async () => {
    let now = 0;
    const { fetcher, calls } = fake({});
    const http = new BoundedHttp(
      'loki',
      'http://loki',
      { ...fast, breakerFailures: 2, breakerCooldownMs: 1000 },
      fetcher,
      () => now,
    );
    await expect(http.text('ready')).rejects.toThrow();
    await expect(http.text('ready')).rejects.toThrow();
    await expect(http.text('ready')).rejects.toBeInstanceOf(CircuitOpenError);
    expect(calls).toHaveLength(2);
    now = 1001;
    await expect(http.text('ready')).rejects.toThrow(/fetch failed/);
    expect(calls).toHaveLength(3);
  });

  it('rejects work beyond the bulkhead queue instead of piling up', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { fetcher } = fake({
      slow: async () => (await gate, new Response('ok')),
    });
    const http = new BoundedHttp(
      'tempo',
      'http://tempo',
      { ...fast, maxConcurrent: 1, maxQueue: 1 },
      fetcher,
    );
    const first = http.text('slow');
    const second = http.text('slow');
    await expect(http.text('slow')).rejects.toBeInstanceOf(BulkheadFullError);
    release();
    await expect(Promise.all([first, second])).resolves.toEqual(['ok', 'ok']);
  });

  it('caps the response size', async () => {
    const { fetcher } = fake({ big: () => new Response('x'.repeat(100)) });
    const http = new BoundedHttp(
      'loki',
      'http://loki',
      { ...fast, maxBytes: 10 },
      fetcher,
    );
    await expect(http.text('big')).rejects.toThrow(/exceeds 10 bytes/);
  });
});

describe('LogQL and TraceQL adapters', () => {
  it('reads Loki streams, extracts trace ids and links the public query URL', async () => {
    const { fetcher, calls } = fake({
      'loki/api/v1/query_range': () =>
        json({
          status: 'success',
          data: {
            result: [
              {
                stream: { service_name: 'payments-api' },
                values: [
                  [
                    '1764705600000000000',
                    `upstream overflow trace_id=${'c'.repeat(32)}`,
                  ],
                ],
              },
            ],
          },
        }),
    });
    const r = await new LokiLogs(
      new BoundedHttp('loki', 'http://loki:3100', fast, fetcher),
      'http://localhost:3100',
    ).queryLogs('payments-api', window);
    expect(new URL(calls[0]).searchParams.get('query')).toBe(
      '{service_name="payments-api"}',
    );
    expect(r.records[0].attributes.trace_id).toBe('c'.repeat(32));
    expect(r.records[0].link).toMatch(
      /^http:\/\/localhost:3100\/loki\/api\/v1\/query_range\?query=/,
    );
    await expect(
      new LokiLogs(
        new BoundedHttp('loki', 'http://l', fast, fetcher),
      ).queryLogs('a"}', window),
    ).rejects.toThrow();
  });

  it('decodes Tempo OTLP JSON with base64 ids and reports missing traces as gaps', async () => {
    const traceId = 'd'.repeat(32);
    const { fetcher } = fake({
      [`api/traces/${traceId}`]: () =>
        json({
          batches: [
            {
              resource: {
                attributes: [
                  {
                    key: 'service.name',
                    value: { stringValue: 'payments-api' },
                  },
                ],
              },
              scopeSpans: [
                {
                  spans: [
                    {
                      spanId: Buffer.from('0102030405060708', 'hex').toString(
                        'base64',
                      ),
                      kind: 'SPAN_KIND_CLIENT',
                      startTimeUnixNano: '1764705600000000000',
                      attributes: [
                        {
                          key: 'http.response.status_code',
                          value: { intValue: '503' },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
      [`api/traces/${'e'.repeat(32)}`]: () =>
        new Response('not found', { status: 404 }),
      'api/search': () =>
        json({
          traces: [
            {
              traceID: traceId,
              rootServiceName: 'gateway-edge',
              startTimeUnixNano: '1764705600000000000',
            },
          ],
        }),
    });
    const tempo = new TempoTraces(
      new BoundedHttp('tempo', 'http://tempo:3200', fast, fetcher),
      'http://localhost:3200',
    );
    const t = await tempo.getTrace(traceId);
    expect(t.records[0].attributes).toMatchObject({
      span_id: '0102030405060708',
      service: 'payments-api',
      kind: 'SPAN_KIND_CLIENT',
    });
    expect(
      (t.records[0].attributes.attributes as Record<string, unknown>)[
        'http.response.status_code'
      ],
    ).toBe(503);
    expect((await tempo.getTrace('e'.repeat(32))).gaps[0]).toMatch(/not found/);
    const s = await tempo.searchTraces('{ status = error }', window);
    expect(s.query?.language).toBe('TraceQL');
    expect(s.records[0].link).toBe(
      `http://localhost:3200/api/traces/${traceId}`,
    );
  });
});

it('probes each backend independently', async () => {
  const { fetcher } = fake({
    'prometheus/-/ready': () => new Response('ok'),
    'loki/ready': () => new Response('', { status: 503 }),
  });
  const r = await new HttpTelemetryProbe(
    {
      prometheus: 'http://prometheus/-/ready',
      loki: 'http://loki/ready',
      collector: 'http://otel:13133',
    },
    500,
    fetcher,
  ).probe();
  expect(r).toEqual([
    { source: 'prometheus', ok: true, detail: undefined },
    { source: 'loki', ok: false, detail: 'HTTP 503' },
    { source: 'collector', ok: false, detail: 'fetch failed' },
  ]);
});
