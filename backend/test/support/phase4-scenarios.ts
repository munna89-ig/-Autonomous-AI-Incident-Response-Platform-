/**
 * Simulated Phase 4 incidents built from the blueprint's scenario descriptions
 * (A, E, I, J, K, L, O, P). They are NOT the official fixture pack. No engine
 * code knows these identifiers: every expectation is derived by the analyzer.
 */
import type {
  Fields,
  Json,
} from '../../src/domain/entities/audit-event.entity.js';
import type { AttributionPolicy } from '../../src/domain/attribution/analyze.js';
import { analyzeIncident } from '../../src/domain/attribution/analyze.js';
import type { ServiceInfo } from '../../src/domain/attribution/impact.js';
import { evaluateSlo } from '../../src/domain/slo/evaluate.js';
import { decodeFixture } from '../../src/adapters/driven/telemetry/compact.js';
import { policy as sloPolicy } from './scenarios.js';

export const SERVICES: Record<string, ServiceInfo> = {
  'gateway-edge': { team: 'TEAM-PLATFORM', onEdgePath: true },
  'payments-api': { team: 'TEAM-PAYMENTS', onEdgePath: true },
  'ledger-service': { team: 'TEAM-LEDGER', onEdgePath: true },
  'kyc-service': { team: 'TEAM-RISK', onEdgePath: true },
  'fx-rates-service': { team: 'TEAM-PLATFORM', onEdgePath: true },
  'fx-rates-cache': { team: 'TEAM-PLATFORM', onEdgePath: false },
  'notification-service': { team: 'TEAM-PLATFORM', onEdgePath: false },
  'settlement-service': { team: 'TEAM-SETTLEMENT', onEdgePath: false },
};
export const OBJECTS: Record<string, string> = {
  'DestinationRule/ledger-service': 'ledger-service',
  'DestinationRule/ledger-service-canary': 'ledger-service',
  'DestinationRule/fx-rates-service': 'fx-rates-service',
  'DestinationRule/fx-rates-cache': 'fx-rates-cache',
  'VirtualService/payments-to-ledger': 'payments-api',
  'Service/ledger-service': 'ledger-service',
  'Deployment/payments-api': 'payments-api',
  'Rollout/payments-api': 'payments-api',
  'Deployment/notification-service': 'notification-service',
};

export const POLICY: AttributionPolicy = {
  effectiveGraceSeconds: 60,
  minExplainedShare: 0.5,
  sev1Burn: 14.4,
  sev2Burn: 1,
  alertWindowSeconds: 60,
  journeys: {
    '/v1/payments/charge': 'Card payment checkout',
    '/v1/ledger/post': 'Ledger posting',
    '/v1/ledger/balance': 'Balance lookup',
  },
};

const COLUMNS = [
  'timestamp',
  'route',
  'service',
  'outcome',
  'status_code',
  'latency_ms',
];

/** Edge requests at 100/s with `bad` failures spread evenly. */
export function edgeRows(
  n: number,
  bad: number,
  route = '/v1/payments/charge',
) {
  return Array.from({ length: n }, (_, i) => {
    const failed = ((i + 1) * bad) % n < bad;
    return [
      Math.floor(i / 100),
      route,
      'gateway-edge',
      failed ? 'error' : 'success',
      failed ? 503 : 200,
      52,
    ];
  });
}

export function fixture(
  start: string,
  rows: Json[][],
  extra: Fields = {},
): Fields {
  return {
    window: { start, end: new Date(Date.parse(start) + 300_000).toISOString() },
    request_observations: { columns: COLUMNS, rows },
    ...extra,
  };
}

let seq = 0;
const hex = (len: number) =>
  (++seq).toString(16).padStart(len, '0').slice(-len);

/** istio_requests_total for one caller -> callee edge at one reporter. */
export function istio(
  reporter: 'source' | 'destination',
  source: string,
  destination: string,
  code: number,
  value: number,
  flags = '-',
  windowStart?: string,
): Fields {
  return {
    name: 'istio_requests_total',
    labels: {
      reporter,
      source_workload: source,
      destination_service_name: destination,
      response_code: String(code),
      response_flags: flags,
    },
    window_start: windowStart ?? null,
    value,
  };
}

export function envoyCounter(
  name: string,
  service: string,
  value: number,
): Fields {
  return {
    name,
    labels: {
      cluster_name: `outbound|8080||${service}.payments.svc.cluster.local`,
    },
    value,
  };
}

/** Istio default TEXT access log line written by `service`'s sidecar. */
export function accessLog(
  at: string,
  service: string,
  direction: 'outbound' | 'inbound',
  host: string,
  code: number,
  flags: string,
  path = '/v1/ledger/post',
): Fields {
  return {
    timestamp: at,
    service,
    level: 'info',
    message: `[${at}] "POST ${path} HTTP/1.1" ${code} ${flags} via_upstream - "-" 0 81 3 - "-" "Go-http-client/1.1" "req-${hex(6)}" "${host}:8080" "10.0.3.4:8080" ${direction}|8080||${host}.payments.svc.cluster.local 10.0.1.9:41234 - default`,
  };
}

/** A trace where `caller`'s CLIENT span to `callee` failed and `callee` has no SERVER span. */
export function orphanTrace(
  caller: string,
  callee: string,
  code: number,
): Fields[] {
  const traceId = hex(32);
  const root = hex(16);
  return [
    {
      trace_id: traceId,
      span_id: root,
      service: caller,
      span_kind: 'SERVER',
      status_code: code,
      attributes: {},
    },
    {
      trace_id: traceId,
      span_id: hex(16),
      parent_span_id: root,
      service: caller,
      span_kind: 'CLIENT',
      status_code: code,
      attributes: { 'peer.service': callee },
    },
  ];
}

export function analyze(
  data: Fields,
  overrides: { services?: Record<string, ServiceInfo> } = {},
) {
  const { observations, evidence } = decodeFixture(data, true);
  const policy = sloPolicy();
  const slo = evaluateSlo({ observations, evidence }, policy);
  const services = overrides.services ?? SERVICES;
  return analyzeIncident({
    observations,
    evidence,
    slo: slo.status === 'NO_DATA' ? null : slo,
    sloPolicy: policy,
    catalog: { services: new Map(Object.entries(services)), objects: OBJECTS },
    policy: POLICY,
    link: (_kind, id) => `/attribution/evidence?stream=test&id=${id}`,
  });
}

/* ---------- Change rows ---------- */

export const POOL_COMMIT = (
  sha: string,
  committed: string,
  merged: string,
): Fields => ({
  sha,
  repo: 'infra/mesh/ledger-service/destination-rule.yaml',
  object: 'DestinationRule/ledger-service',
  changes: [
    {
      field: 'trafficPolicy.connectionPool.tcp.maxConnections',
      old: 200,
      new: 20,
    },
    {
      field: 'trafficPolicy.connectionPool.http.http1MaxPendingRequests',
      old: 1024,
      new: 32,
    },
  ],
  author: 'rafiq.hasan',
  committer: 'rafiq.hasan',
  merged_by: 'nadia.karim',
  committed_at: committed,
  merged_at: merged,
  message: 'tune ledger pool',
});

export const SYNC = (revision: string, at: string): Fields => ({
  revision,
  application: 'mesh',
  synced_at: at,
  initiated_by: 'automated',
  controller: 'argocd',
});

/* ---------- Scenarios ---------- */

/** A: pool collapse. 4,260 UO at payments-api's sidecar toward ledger-service. */
export function scenarioA() {
  const start = '2026-12-03T02:05:00+06:00';
  const traces = [1, 2, 3].flatMap(() =>
    orphanTrace('payments-api', 'ledger-service', 503),
  );
  return fixture(start, edgeRows(30_000, 4260), {
    metric_series: [
      istio('source', 'payments-api', 'ledger-service', 503, 4260, 'UO', start),
      istio(
        'source',
        'payments-api',
        'ledger-service',
        200,
        25_740,
        '-',
        start,
      ),
      istio(
        'destination',
        'payments-api',
        'ledger-service',
        200,
        25_740,
        '-',
        start,
      ),
      istio(
        'destination',
        'gateway-edge',
        'payments-api',
        503,
        4260,
        '-',
        start,
      ),
      istio('source', 'gateway-edge', 'payments-api', 503, 4260, '-', start),
      envoyCounter('upstream_cx_overflow', 'ledger-service', 18_342),
      envoyCounter('upstream_rq_pending_overflow', 'ledger-service', 4260),
    ],
    log_lines: [
      accessLog(
        '2026-12-02T20:05:01.000Z',
        'payments-api',
        'outbound',
        'ledger-service',
        503,
        'UO',
      ),
      accessLog(
        '2026-12-02T20:05:02.000Z',
        'payments-api',
        'outbound',
        'ledger-service',
        503,
        'UO',
      ),
    ],
    trace_spans: traces,
    git_commits: [
      POOL_COMMIT(
        'a41f9c2',
        '2026-12-03T01:58:10+06:00',
        '2026-12-03T02:00:30+06:00',
      ),
      {
        sha: '9b1e3d0',
        object: 'Deployment/notification-service',
        changes: [
          {
            field: 'template.spec.containers[0].image',
            old: 'notify:2.3.0',
            new: 'notify:2.3.1',
          },
        ],
        author: 'renovate[bot]',
        merged_by: 'tanvir.ahmed',
        committed_at: '2026-12-03T02:03:00+06:00',
        merged_at: '2026-12-03T02:04:00+06:00',
      },
    ],
    gitops_syncs: [
      SYNC('a41f9c2', '2026-12-03T02:01:00+06:00'),
      SYNC('9b1e3d0', '2026-12-03T02:04:30+06:00'),
    ],
    k8s_audit: [
      {
        auditID: 'audit-7781',
        verb: 'patch',
        user: {
          username:
            'system:serviceaccount:argocd:argocd-application-controller',
        },
        objectRef: {
          resource: 'destinationrules',
          name: 'ledger-service',
          namespace: 'payments',
        },
        changes: [
          {
            field: 'trafficPolicy.connectionPool.tcp.maxConnections',
            old: 200,
            new: 20,
          },
          {
            field: 'trafficPolicy.connectionPool.http.http1MaxPendingRequests',
            old: 1024,
            new: 32,
          },
        ],
        stageTimestamp: '2026-12-02T20:01:00Z',
      },
    ],
    feature_flags: [],
  });
}

/** E: one payments-api pod in CrashLoopBackOff; the other five serve traffic. */
export function scenarioE() {
  const start = '2026-12-03T03:00:00+06:00';
  const pods = Array.from({ length: 6 }, (_, i) => ({
    pod: `payments-api-7d9f8c-${['a1', 'b2', 'c3', 'd4', 'e5', 'f6'][i]}`,
    service: 'payments-api',
    phase: i === 3 ? 'Running' : 'Running',
    ready: i !== 3,
    reason: i === 3 ? 'CrashLoopBackOff' : 'Ready',
    restarts: i === 3 ? 9 : 0,
  }));
  return fixture(start, edgeRows(30_000, 3), {
    pod_status: pods,
    git_commits: [],
    gitops_syncs: [],
    k8s_audit: [],
    feature_flags: [],
  });
}

/**
 * I: an app deploy and the pool commit six minutes apart. `observed` selects
 * which mechanism the data actually shows, so the same changes rank differently.
 */
export function scenarioI(observed: 'pool' | 'app') {
  const start = '2026-12-03T04:10:00+06:00';
  const pool = observed === 'pool';
  const metrics = pool
    ? [
        istio(
          'source',
          'payments-api',
          'ledger-service',
          503,
          3000,
          'UO',
          start,
        ),
        istio(
          'source',
          'payments-api',
          'ledger-service',
          200,
          27_000,
          '-',
          start,
        ),
        istio(
          'destination',
          'gateway-edge',
          'payments-api',
          503,
          3000,
          '-',
          start,
        ),
        envoyCounter('upstream_rq_pending_overflow', 'ledger-service', 3000),
      ]
    : [
        istio(
          'source',
          'payments-api',
          'ledger-service',
          200,
          30_000,
          '-',
          start,
        ),
        istio(
          'destination',
          'gateway-edge',
          'payments-api',
          503,
          3000,
          '-',
          start,
        ),
        istio('source', 'gateway-edge', 'payments-api', 503, 3000, '-', start),
      ];
  return fixture(start, edgeRows(30_000, 3000), {
    metric_series: metrics,
    log_lines: pool
      ? [
          accessLog(
            '2026-12-02T22:10:05.000Z',
            'payments-api',
            'outbound',
            'ledger-service',
            503,
            'UO',
          ),
        ]
      : [
          accessLog(
            '2026-12-02T22:10:05.000Z',
            'payments-api',
            'inbound',
            'payments-api',
            503,
            '-',
            '/v1/payments/charge',
          ),
        ],
    trace_spans: pool ? orphanTrace('payments-api', 'ledger-service', 503) : [],
    git_commits: [
      {
        sha: 'c0ffee1',
        object: 'Deployment/payments-api',
        changes: [
          {
            field: 'template.spec.containers[0].image',
            old: 'payments:1.42.0',
            new: 'payments:1.43.0',
          },
        ],
        author: 'farhan.islam',
        merged_by: 'nadia.karim',
        committed_at: '2026-12-03T03:55:00+06:00',
        merged_at: '2026-12-03T03:58:00+06:00',
      },
      POOL_COMMIT(
        'd00d2a7',
        '2026-12-03T03:59:00+06:00',
        '2026-12-03T04:03:00+06:00',
      ),
    ],
    gitops_syncs: [
      SYNC('c0ffee1', '2026-12-03T03:58:30+06:00'),
      SYNC('d00d2a7', '2026-12-03T04:04:30+06:00'),
    ],
    k8s_audit: [],
    feature_flags: [],
  });
}

/** J: pool cut 3h before the evening peak; an innocent retry tweak 5 minutes before. */
export function scenarioJ() {
  const start = '2026-12-03T19:00:00+06:00';
  return fixture(start, edgeRows(30_000, 2400), {
    metric_series: [
      istio('source', 'payments-api', 'ledger-service', 503, 2400, 'UO', start),
      istio(
        'source',
        'payments-api',
        'ledger-service',
        200,
        27_600,
        '-',
        start,
      ),
      envoyCounter('upstream_cx_overflow', 'ledger-service', 9100),
      envoyCounter('upstream_rq_pending_overflow', 'ledger-service', 2400),
    ],
    log_lines: [
      accessLog(
        '2026-12-03T13:00:04.000Z',
        'payments-api',
        'outbound',
        'ledger-service',
        503,
        'UO',
      ),
    ],
    trace_spans: orphanTrace('payments-api', 'ledger-service', 503),
    git_commits: [
      POOL_COMMIT(
        'e3b0c44',
        '2026-12-03T15:50:00+06:00',
        '2026-12-03T15:55:00+06:00',
      ),
      {
        sha: '5f2a9d1',
        object: 'VirtualService/payments-to-ledger',
        changes: [{ field: 'http[0].retries.attempts', old: 2, new: 3 }],
        author: 'sadia.rahman',
        merged_by: 'nadia.karim',
        committed_at: '2026-12-03T18:52:00+06:00',
        merged_at: '2026-12-03T18:54:00+06:00',
      },
    ],
    gitops_syncs: [
      SYNC('e3b0c44', '2026-12-03T16:00:00+06:00'),
      SYNC('5f2a9d1', '2026-12-03T18:55:00+06:00'),
    ],
    k8s_audit: [],
    feature_flags: [],
  });
}

/** K: a feature-flag flip makes ledger-service return 503; infra/mesh is unchanged. */
export function scenarioK() {
  const start = '2026-12-03T05:00:00+06:00';
  return fixture(start, edgeRows(30_000, 1800), {
    metric_series: [
      istio('source', 'payments-api', 'ledger-service', 503, 1800, '-', start),
      istio(
        'destination',
        'payments-api',
        'ledger-service',
        503,
        1800,
        '-',
        start,
      ),
      istio(
        'source',
        'payments-api',
        'ledger-service',
        200,
        28_200,
        '-',
        start,
      ),
      istio(
        'destination',
        'gateway-edge',
        'payments-api',
        503,
        1800,
        '-',
        start,
      ),
    ],
    log_lines: [
      accessLog(
        '2026-12-02T23:00:03.000Z',
        'ledger-service',
        'inbound',
        'ledger-service',
        503,
        '-',
      ),
    ],
    trace_spans: [
      {
        trace_id: hex(32),
        span_id: hex(16),
        service: 'ledger-service',
        span_kind: 'SERVER',
        status_code: 503,
        attributes: {},
      },
    ],
    git_commits: [],
    gitops_syncs: [],
    k8s_audit: [
      {
        auditID: 'audit-9001',
        verb: 'get',
        user: { username: 'mahin.chowdhury' },
        objectRef: { resource: 'configmaps', name: 'ledger-config' },
        stageTimestamp: '2026-12-02T22:58:00Z',
      },
    ],
    feature_flags: [
      {
        id: 'FLAG-311',
        flag: 'ledger-strict-idempotency',
        service: 'ledger-service',
        previous: false,
        current: true,
        changed_by: 'mahin.chowdhury',
        changed_at: '2026-12-03T04:58:00+06:00',
      },
    ],
  });
}

/** L: ledger-service's database pool saturates; genuine 503 at both reporters; no change. */
export function scenarioL() {
  const start = '2026-12-03T06:00:00+06:00';
  const trace = hex(32);
  const server = hex(16);
  return fixture(start, edgeRows(30_000, 2100), {
    metric_series: [
      istio('source', 'payments-api', 'ledger-service', 503, 2100, '-', start),
      istio(
        'destination',
        'payments-api',
        'ledger-service',
        503,
        2100,
        '-',
        start,
      ),
      istio(
        'source',
        'payments-api',
        'ledger-service',
        200,
        27_900,
        '-',
        start,
      ),
    ],
    log_lines: [
      {
        timestamp: '2026-12-03T00:00:02.000Z',
        service: 'ledger-service',
        level: 'error',
        message:
          'HikariPool-1 - Connection is not available, request timed out after 30000ms',
      },
      accessLog(
        '2026-12-03T00:00:02.000Z',
        'ledger-service',
        'inbound',
        'ledger-service',
        503,
        '-',
      ),
    ],
    trace_spans: [
      {
        trace_id: trace,
        span_id: server,
        service: 'ledger-service',
        span_kind: 'SERVER',
        status_code: 503,
        attributes: {},
      },
      {
        trace_id: trace,
        span_id: hex(16),
        parent_span_id: server,
        service: 'ledger-service',
        span_kind: 'CLIENT',
        attributes: {
          'db.system': 'postgresql',
          'db.name': 'ledger-postgres',
          'error.type': 'ConnectionPoolTimeout',
        },
      },
    ],
    git_commits: [
      {
        sha: '77aa001',
        object: 'DestinationRule/fx-rates-cache',
        changes: [
          {
            field: 'trafficPolicy.connectionPool.tcp.maxConnections',
            old: 100,
            new: 50,
          },
        ],
        author: 'imran.k',
        committed_at: '2026-12-03T05:40:00+06:00',
      },
    ],
    gitops_syncs: [SYNC('77aa001', '2026-12-03T05:41:00+06:00')],
    k8s_audit: [],
    feature_flags: [],
  });
}

/** O: 22 services; 15 alert within one minute because ledger-service fails underneath them. */
export function scenarioO() {
  const start = '2026-12-03T07:00:00+06:00';
  const background = Array.from(
    { length: 14 },
    (_, i) => `svc-${String(i + 1).padStart(2, '0')}`,
  );
  const services: Record<string, ServiceInfo> = { ...SERVICES };
  for (const s of background)
    services[s] = { team: 'TEAM-BG', onEdgePath: false };
  const topology: Fields[] = [
    { caller: 'gateway-edge', callee: 'payments-api' },
    { caller: 'payments-api', callee: 'ledger-service' },
    { caller: 'payments-api', callee: 'kyc-service' },
    { caller: 'settlement-service', callee: 'ledger-service' },
    { caller: 'notification-service', callee: 'settlement-service' },
  ];
  // Eleven background services call ledger-service directly or through settlement.
  background
    .slice(0, 6)
    .forEach((s) => topology.push({ caller: s, callee: 'ledger-service' }));
  background
    .slice(6, 11)
    .forEach((s) => topology.push({ caller: s, callee: 'settlement-service' }));
  background
    .slice(11)
    .forEach((s) => topology.push({ caller: s, callee: 'kyc-service' }));
  const alerting = [
    'ledger-service',
    'payments-api',
    'gateway-edge',
    'settlement-service',
    'notification-service',
    ...background.slice(0, 10),
  ];
  return {
    services,
    data: fixture(start, edgeRows(30_000, 2400), {
      topology,
      alerts: alerting.map((service, i) => ({
        service,
        alertname: 'HighErrorRate',
        fired_at: new Date(
          Date.parse(start) + (i === 0 ? 0 : 5_000 + i * 3_000),
        ).toISOString(),
      })),
      metric_series: [
        istio(
          'source',
          'payments-api',
          'ledger-service',
          503,
          2400,
          'UO',
          start,
        ),
        istio(
          'source',
          'payments-api',
          'ledger-service',
          200,
          27_600,
          '-',
          start,
        ),
        envoyCounter('upstream_rq_pending_overflow', 'ledger-service', 2400),
      ],
      log_lines: [
        accessLog(
          '2026-12-03T01:00:03.000Z',
          'payments-api',
          'outbound',
          'ledger-service',
          503,
          'UO',
        ),
      ],
      trace_spans: orphanTrace('payments-api', 'ledger-service', 503),
      git_commits: [
        POOL_COMMIT(
          '4b825dc',
          '2026-12-03T06:50:00+06:00',
          '2026-12-03T06:55:00+06:00',
        ),
      ],
      gitops_syncs: [SYNC('4b825dc', '2026-12-03T06:56:00+06:00')],
      k8s_audit: [],
      feature_flags: [],
    }),
  };
}

/** P: traces sampled out, Git history rewritten, and a scrape gap; no edge SLI available. */
export function scenarioP() {
  const start = '2026-12-03T08:00:00+06:00';
  return {
    window: { start, end: '2026-12-03T08:05:00+06:00' },
    request_observations: { columns: ['timestamp', 'outcome'], rows: [] },
    metric_series: [
      istio('source', 'payments-api', 'ledger-service', 503, 900, 'UO', start),
    ],
    scrape_gaps: [
      {
        series:
          'istio_requests_total{destination_service_name="ledger-service"}',
        from: '2026-12-03T08:01:00+06:00',
        to: '2026-12-03T08:04:00+06:00',
      },
    ],
    evidence_unavailable: [
      { source: 'traces: 1% head sampling dropped every failing trace' },
    ],
    git_commits: [
      POOL_COMMIT(
        '1a2b3c4',
        '2026-12-03T07:40:00+06:00',
        '2026-12-03T07:45:00+06:00',
      ),
    ],
    gitops_syncs: [
      SYNC('1a2b3c4', '2026-12-03T07:46:00+06:00'),
      SYNC('deadbee', '2026-12-03T07:50:00+06:00'),
    ],
    k8s_audit: [],
    feature_flags: [],
  } as Fields;
}
