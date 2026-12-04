/**
 * Simulated scenario data built from the blueprint's published counts. These are
 * NOT the official fixture pack: they reproduce its numbers so the SLO engine can
 * be verified before the pack is placed under fixtures/. No engine code knows
 * these values; every expectation is derived by the evaluator.
 */
import type {
  Fields,
  Json,
} from '../../src/domain/entities/audit-event.entity.js';
import type { SloPolicy } from '../../src/domain/slo/policy.js';
import { decodeFixture } from '../../src/adapters/driven/telemetry/compact.js';

export const START = '2026-12-03T02:00:00+06:00';
const COLUMNS = [
  'timestamp',
  'route',
  'service',
  'outcome',
  'status_code',
  'attempt_number',
  'is_canary',
  'mesh_rejected',
  'latency_ms',
  'merchant',
];

type Row = [
  number,
  string,
  string,
  string,
  number,
  number,
  boolean,
  boolean,
  number,
  string,
];

function row(
  i: number,
  perSecond: number,
  o: Partial<Record<string, Json>> = {},
): Row {
  const outcome = (o.outcome as string) ?? 'success';
  return [
    Math.floor(i / perSecond),
    (o.route as string) ?? '/v1/payments/charge',
    'gateway-edge',
    outcome,
    (o.status as number) ?? (outcome === 'success' ? 200 : 503),
    (o.attempt as number) ?? 1,
    (o.canary as boolean) ?? false,
    (o.meshRejected as boolean) ?? false,
    (o.latency as number) ?? 52,
    (o.merchant as string) ?? `M-${1000 + (i % 5)}`,
  ];
}

/** Spread `bad` failures evenly through `n` positions. */
function spread(i: number, bad: number, n: number) {
  return ((i + 1) * bad) % n < bad;
}

export function compact(rows: Row[], extra: Fields = {}): Fields {
  return {
    window: { start: START },
    request_observations: { columns: COLUMNS, rows },
    ...extra,
  };
}

export function decode(fixture: Fields) {
  return decodeFixture(fixture, true);
}

/** A: 30,000 edge requests, 4,260 errors (14.2%) over 5 minutes. */
export function scenarioA(withMetrics = false) {
  const rows = Array.from({ length: 30_000 }, (_, i) =>
    row(i, 100, { outcome: spread(i, 4260, 30_000) ? 'error' : 'success' }),
  );
  if (!withMetrics) return compact(rows);
  const metric_series: Fields[] = [];
  for (let m = 0; m < 5; m++) {
    const slice = rows.slice(m * 6000, (m + 1) * 6000);
    const bad = slice.filter((r) => r[3] === 'error').length;
    const ws = new Date(Date.parse(START) + m * 60_000).toISOString();
    for (const [code, value] of [
      ['503', bad],
      ['200', 6000 - bad],
    ] as const)
      metric_series.push({
        name: 'istio_requests_total',
        labels: {
          destination_service_name: 'gateway-edge',
          response_code: code,
        },
        window_start: ws,
        value,
      });
  }
  return compact(rows, { metric_series });
}

/** B: 4,242 failing canary requests + 18 of 25,758 stable failures. */
export function scenarioB() {
  const rows: Row[] = [];
  for (let i = 0; i < 30_000; i++) {
    const canary = i % 30_000 < 4242;
    rows.push(
      row(i, 100, {
        canary,
        outcome: canary || spread(i - 4242, 18, 25_758) ? 'error' : 'success',
      }),
    );
  }
  return compact(rows);
}

/** C: 9,000 mesh local rate-limit 429s (RL) out of 30,000; 21 of 21,000 user-visible errors. */
export function scenarioC() {
  let served = 0;
  return compact(
    Array.from({ length: 30_000 }, (_, i) => {
      if (spread(i, 9000, 30_000))
        return row(i, 100, {
          outcome: 'rate_limited',
          status: 429,
          meshRejected: true,
        });
      const j = served++;
      return row(i, 100, {
        outcome: spread(j, 21, 21_000) ? 'error' : 'success',
      });
    }),
  );
}

/**
 * D: 30,000 user requests, 1,200 fail after 3 attempts each: 2,400 retry attempts,
 * 3,600 failed attempts out of 32,400.
 */
export function scenarioD() {
  const rows: Row[] = [];
  let failed = 0;
  for (let i = 0; i < 30_000; i++) {
    const fails = spread(i, 1200, 30_000);
    rows.push(row(i, 100, { outcome: fails ? 'error' : 'success' }));
    if (!fails) continue;
    failed++;
    rows.push(row(i, 100, { outcome: 'error', attempt: 2 }));
    rows.push(row(i, 100, { outcome: 'error', attempt: 3 }));
  }
  return compact(rows, {
    metric_series: [
      {
        name: 'upstream_rq_total',
        labels: { cluster: 'ledger-service' },
        value: rows.length,
      },
      {
        name: 'upstream_rq_retry',
        labels: { cluster: 'ledger-service' },
        value: failed * 2,
      },
    ],
  });
}

export const N_ROUTES = [
  '/v1/ledger/post',
  '/v1/ledger/balance',
  '/v1/kyc/verify',
];

/**
 * N: gray failure. Two hours at 90 requests/min across three routes. In the last
 * hour some ledger pods are slow: 30% of ledger requests take 800 ms. No errors.
 */
export function scenarioN() {
  const rows: Row[] = [];
  for (let m = 0; m < 120; m++)
    for (let k = 0; k < 90; k++) {
      const route = N_ROUTES[k % 3];
      const ledger = route.startsWith('/v1/ledger');
      const slow = m >= 60 && ledger && k % 10 < 3;
      rows.push([
        m * 60 + Math.floor(k / 2),
        route,
        'gateway-edge',
        'success',
        200,
        1,
        false,
        false,
        slow ? 800 : 40,
        'M-1001',
      ]);
    }
  return compact(rows);
}

/**
 * R8: 72 hours of 1-minute cumulative counters for five merchants. M-1007 fails
 * every request at 1 request/min inside a 4,000 request/min healthy aggregate.
 * M-1001 restarts at minute 2000 (counter reset); M-1002 misses scrapes for
 * minutes 3000-3010; M-2000 is a low-traffic merchant.
 */
export function countersFixture() {
  const merchants: Record<string, { perMin: number; badPerMin: number }> = {
    'M-1001': { perMin: 1000, badPerMin: 0 },
    'M-1002': { perMin: 1000, badPerMin: 1 },
    'M-1003': { perMin: 1000, badPerMin: 0 },
    'M-1004': { perMin: 1000, badPerMin: 0 },
    'M-1007': { perMin: 1, badPerMin: 1 },
  };
  const rows: Json[][] = [];
  let expectedTotal = 0;
  let expectedBad = 0;
  for (const [merchant, m] of Object.entries(merchants)) {
    let total = 0;
    let bad = 0;
    for (let min = 0; min < 72 * 60; min++) {
      total += m.perMin;
      bad += m.badPerMin;
      if (merchant === 'M-1001' && min === 2000) {
        // Restart just after the previous scrape: this scrape only sees its own minute.
        total = m.perMin;
        bad = m.badPerMin;
      }
      if (min > 0) {
        expectedTotal += m.perMin;
        expectedBad += m.badPerMin;
      }
      if (merchant === 'M-1002' && min >= 3000 && min <= 3010) continue;
      rows.push([min * 60, 'gateway-edge', merchant, total, bad]);
    }
  }
  // Low-traffic merchant: 10 requests, 1 failure, sampled every minute for 10 minutes.
  for (let min = 0; min <= 10; min++)
    rows.push([min * 60, 'gateway-edge', 'M-2000', min, min >= 5 ? 1 : 0]);
  expectedTotal += 10;
  expectedBad += 1;
  return {
    fixture: {
      window: { start: '2026-11-30T02:00:00+06:00' },
      request_observations: { columns: ['timestamp', 'outcome'], rows: [] },
      counter_samples: {
        columns: ['timestamp', 'service', 'merchant', 'total', 'bad'],
        rows,
      },
    } as Fields,
    expectedTotal,
    expectedBad,
  };
}

export function policy(overrides: Partial<SloPolicy> = {}): SloPolicy {
  return {
    service: 'gateway-edge',
    objective: 0.999,
    windowDays: 30,
    measurementPoint: 'gateway-edge',
    userVisible: true,
    exclusions: { activeCanary: true, localRateLimit: true, retries: true },
    tiers: [
      { longMinutes: 60, shortMinutes: 5, threshold: 14.4 },
      { longMinutes: 360, shortMinutes: 30, threshold: 6 },
      { longMinutes: 1440, shortMinutes: 120, threshold: 3 },
      { longMinutes: 4320, shortMinutes: 360, threshold: 1 },
    ],
    history: 'assume-clean',
    lowTrafficMinRequests: 50,
    latency: { thresholdMs: 300, objective: 0.99 },
    segmentField: 'merchant',
    counters: { intervalSeconds: 60, gapToleranceIntervals: 2 },
    ...overrides,
  };
}
