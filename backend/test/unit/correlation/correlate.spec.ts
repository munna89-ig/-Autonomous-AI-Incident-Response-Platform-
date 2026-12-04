import { describe, expect, it } from 'vitest';
import type { Fields } from '../../../src/domain/entities/audit-event.entity.js';
import {
  correlate,
  correlationInput,
} from '../../../src/domain/correlation/correlate.js';
import { normalizeAttributes } from '../../../src/domain/correlation/semconv.js';
import { parseTraceparent } from '../../../src/domain/correlation/traceparent.js';
import { isBad } from '../../../src/domain/slo/exclusions.js';
import { persistFixture } from '../../../src/domain/use-cases/fixture-history.js';
import { correlateStream } from '../../../src/domain/use-cases/collect-correlate.js';
import { decodeFixture } from '../../../src/adapters/driven/telemetry/compact.js';
import { MemoryStore } from '../../support/memory-store.js';

const T = (n: number) => n.toString(16).padStart(32, 'a');
const S = (n: number) => n.toString(16).padStart(16, 'b');

/**
 * Scenario-A-shaped evidence: payments-api calls ledger-service; the ledger pool
 * overflowed so the CLIENT span returns 503 UO and no ledger SERVER span exists.
 */
function fixture(): Fields {
  return {
    window: { start: '2026-12-03T02:05:00+06:00' },
    request_observations: {
      columns: [
        'timestamp',
        'outcome',
        'service',
        'trace_id',
        'x-request-id',
        'traceparent',
      ],
      rows: [
        [0, 'error', 'gateway-edge', T(1), 'req-1', null],
        [1, 'success', 'gateway-edge', T(2), 'req-2', null],
        [2, 'error', 'gateway-edge', null, 'req-3', '00-xyz-bad-01'],
        [3, 'success', 'gateway-edge', null, 'req-4', `00-${T(9)}-${S(9)}-00`],
        [4, 'error', 'gateway-edge', T(8), 'req-5', null],
      ],
    },
    trace_spans: [
      // Trace 1: orphan CLIENT span (positive evidence).
      {
        trace_id: T(1),
        span_id: S(1),
        span_kind: 'SERVER',
        service: 'payments-api',
      },
      {
        trace_id: T(1),
        span_id: S(2),
        parent_span_id: S(1),
        span_kind: 'SPAN_KIND_CLIENT',
        service: 'payments-api',
        attributes: {
          'net.peer.name': 'ledger-service',
          'http.status_code': 503,
          response_flags: 'UO',
        },
      },
      // Trace 2: complete call.
      {
        trace_id: T(2),
        span_id: S(3),
        span_kind: 'SERVER',
        service: 'payments-api',
      },
      {
        trace_id: T(2),
        span_id: S(4),
        parent_span_id: S(3),
        span_kind: 'CLIENT',
        service: 'payments-api',
        attributes: { 'peer.service': 'ledger-service' },
      },
      {
        trace_id: T(2),
        span_id: S(5),
        parent_span_id: S(4),
        span_kind: 'SERVER',
        service: 'ledger-service',
      },
      // Trace 3: split by tail sampling (parent span missing).
      {
        trace_id: T(3),
        span_id: S(6),
        parent_span_id: S(99),
        span_kind: 'SERVER',
        service: 'kyc-service',
      },
      // Broken ids.
      {
        trace_id: 'not-a-trace',
        span_id: S(7),
        span_kind: 'SERVER',
        service: 'kyc-service',
      },
    ],
    log_lines: [
      {
        id: 'LOG-A',
        service: 'payments-api',
        trace_id: T(1),
        message: 'upstream connect error UO',
      },
      {
        id: 'LOG-B',
        service: 'payments-api',
        'x-request-id': 'req-2',
        message: 'ok',
      },
      {
        id: 'LOG-C',
        service: 'payments-api',
        trace_id: T(7),
        message: 'orphan log',
      },
    ],
    metric_series: [
      {
        name: 'istio_requests_total',
        labels: {
          destination_service_name: 'ledger-service',
          response_code: '503',
        },
        value: 4260,
        exemplars: [{ trace_id: T(1) }, { trace_id: T(5) }],
      },
    ],
  };
}

function report() {
  const { observations, evidence } = decodeFixture(fixture() as never, true);
  const { renamed, ...input } = correlationInput(observations, evidence, isBad);
  return { renamed, r: correlate(input) };
}

describe('Correlate stage', () => {
  const { r, renamed } = report();
  const gap = (kind: string) => r.gaps.filter((g) => g.kind === kind);

  it('joins requests, spans, logs and exemplars by trace_id', () => {
    const t1 = r.groups.find((g) => g.traceId === T(1))!;
    expect(t1.requests).toEqual(['REQ-00001']);
    expect(t1.spans).toHaveLength(2);
    expect(t1.logs).toEqual(['LOG-A']);
    expect(t1.exemplars).toHaveLength(1);
    expect(t1.joinedBy).toEqual(['trace_id', 'exemplar']);
  });

  it('joins a log that carries only x-request-id through its request', () => {
    const t2 = r.groups.find((g) => g.traceId === T(2))!;
    expect(t2.logs).toEqual(['LOG-B']);
    expect(t2.joinedBy).toContain('x-request-id');
  });

  it('treats an orphan CLIENT span as positive evidence naming caller and callee', () => {
    expect(r.orphanClientSpans).toHaveLength(1);
    expect(r.orphanClientSpans[0]).toMatchObject({
      traceId: T(1),
      caller: 'payments-api',
      callee: 'ledger-service',
      statusCode: 503,
      traceComplete: true,
    });
    expect(r.orphanClientSpans[0].finding).toMatch(
      /never reached ledger-service/,
    );
  });

  it('reports every failure to join as an explicit evidence gap', () => {
    expect(
      gap('broken-traceparent')
        .map((g) => g.sample)
        .flat(),
    ).toEqual(expect.arrayContaining(['REQ-00003']));
    expect(gap('broken-traceparent').some((g) => g.source === 'traces')).toBe(
      true,
    );
    expect(gap('split-tail-sampling')[0]).toMatchObject({ count: 1 });
    expect(gap('dropped-exemplar')[0].detail).toMatch(/not found/);
    expect(gap('sampled-out')[0].sample).toEqual(['REQ-00004']);
    const failed = gap('failed-join');
    expect(failed.find((g) => g.source === 'logs')!.sample).toEqual(['LOG-C']);
    expect(failed.find((g) => g.source === 'traces')!.detail).toMatch(
      /error request has no trace/,
    );
  });

  it('joins services across signals by normalized labels and translates legacy semconv', () => {
    expect(r.labelJoin['ledger-service']).toMatchObject({ metrics: 1 });
    expect(r.labelJoin['ledger-service'].spans).toBeGreaterThan(0);
    expect(renamed).toEqual(
      expect.arrayContaining([
        'net.peer.name',
        'http.status_code',
        'destination_service_name',
        'x-request-id',
      ]),
    );
  });

  it('declares missing signals as unavailable evidence instead of guessing', () => {
    const empty = correlate({
      requests: [],
      spans: [],
      logs: [],
      exemplars: [],
      metrics: [],
      unavailable: ['tempo'],
    });
    expect(
      empty.gaps
        .filter((g) => g.kind === 'evidence-unavailable')
        .map((g) => g.source),
    ).toEqual(['tempo', 'traces', 'logs', 'metrics']);
  });
});

it('correlates a stored fixture stream through the event store', async () => {
  const store = new MemoryStore();
  const { observations, evidence } = decodeFixture(fixture() as never, true);
  const { stream } = await persistFixture(
    { source: 'corr.json', digest: 'x', observations, evidence },
    store,
  );
  const r = await correlateStream(store, stream as string);
  expect(r.stats.orphanClientSpans).toBe(1);
  expect(r.semconv.normalizedAttributes.length).toBeGreaterThan(0);
});

describe('boundary helpers', () => {
  it('validates W3C traceparent', () => {
    expect(parseTraceparent(`00-${T(1)}-${S(1)}-01`)).toMatchObject({
      valid: true,
      sampled: true,
    });
    expect(parseTraceparent(`00-${'0'.repeat(32)}-${S(1)}-01`)).toMatchObject({
      valid: false,
      reason: 'all-zero trace-id',
    });
    expect(parseTraceparent(`ff-${T(1)}-${S(1)}-01`)).toMatchObject({
      valid: false,
    });
  });

  it('prefers the current semconv name when both are present', () => {
    expect(
      normalizeAttributes({
        'http.status_code': 500,
        'http.response.status_code': 503,
      }).attributes,
    ).toEqual({
      'http.response.status_code': 503,
    });
  });
});
