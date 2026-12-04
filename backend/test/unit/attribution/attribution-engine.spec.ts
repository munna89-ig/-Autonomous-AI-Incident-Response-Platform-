import { describe, expect, it } from 'vitest';
import {
  classify,
  parseAccessLog,
} from '../../../src/domain/attribution/failure-modes.js';
import {
  normalizeChanges,
  principal,
} from '../../../src/domain/attribution/change-events.js';
import {
  magnitude,
  mechanismFor,
} from '../../../src/domain/attribution/mechanisms.js';
import { groupAlerts } from '../../../src/domain/attribution/impact.js';
import {
  accessLog,
  analyze,
  edgeRows,
  envoyCounter,
  fixture,
  istio,
  orphanTrace,
  POOL_COMMIT,
  SYNC,
} from '../../support/phase4-scenarios.js';

describe('response_flags x reporter classification', () => {
  it.each([
    [503, ['UO'], 'source', 'UO'],
    [503, ['UC'], 'source', 'UC'],
    [503, ['UH'], 'source', 'UH'],
    [504, ['UT'], 'source', 'UT'],
    [429, ['RL'], 'source', 'RL'],
    [503, ['URX'], 'source', 'URX'],
    [503, [], 'destination', 'upstream-5xx'],
    [503, [], 'source', 'upstream-5xx'],
    [503, ['NR'], 'source', 'mesh-other'],
  ] as const)('%i %j at %s -> %s', (code, flags, reporter, mode) => {
    expect(classify(code, [...flags], reporter)).toBe(mode);
  });
  it('ignores successes and client errors other than 429', () => {
    expect(classify(200, [], 'source')).toBeUndefined();
    expect(classify(404, [], 'source')).toBeUndefined();
  });
  it('parses the Istio TEXT access log format', () => {
    const line = accessLog(
      '2026-12-02T20:05:01.000Z',
      'payments-api',
      'outbound',
      'ledger-service',
      503,
      'UO',
    );
    expect(parseAccessLog(line.message as string)).toMatchObject({
      code: 503,
      flags: ['UO'],
      direction: 'outbound',
      host: 'ledger-service',
      route: '/v1/ledger/post',
    });
  });
});

describe('change event ACL', () => {
  it.each([
    ['nadia.karim', 'human'],
    ['renovate[bot]', 'bot'],
    ['argocd', 'bot'],
    ['flux-system', 'bot'],
    ['automated', 'bot'],
    [
      'system:serviceaccount:argocd:argocd-application-controller',
      'service-account',
    ],
    ['deployer-sa', 'service-account'],
  ])('%s is a %s', (name, kind) => {
    expect(principal(name)?.kind).toBe(kind);
  });

  it('reports sources that were not searched and syncs of unknown revisions', () => {
    const r = normalizeChanges({
      git: [
        POOL_COMMIT(
          'abc1234',
          '2026-12-03T01:00:00+06:00',
          '2026-12-03T01:05:00+06:00',
        ),
      ],
      gitops: [
        SYNC('abc1234', '2026-12-03T01:06:00+06:00'),
        SYNC('ffff000', '2026-12-03T01:07:00+06:00'),
      ],
      'k8s-audit': undefined,
      'feature-flag': undefined,
    });
    expect(r.changes[0].effectiveBasis).toBe('GitOps sync time');
    expect(r.searched.filter((s) => !s.searched).map((s) => s.source)).toEqual([
      'k8s-audit',
      'feature-flag',
    ]);
    expect(r.gaps.map((g) => g.kind)).toEqual([
      'history-rewritten',
      'source-unavailable',
      'source-unavailable',
    ]);
  });
});

describe('mechanisms', () => {
  it('parses durations and matches fields by object kind', () => {
    expect(magnitude('250ms')).toBe(250);
    expect(magnitude('1.5s')).toBe(1500);
    expect(
      mechanismFor(
        'DestinationRule',
        'trafficPolicy.connectionPool.tcp.maxConnections',
      )?.id,
    ).toBe('connection-pool-max-connections');
    expect(mechanismFor('VirtualService', 'http[0].timeout')?.id).toBe(
      'route-timeout',
    );
    expect(mechanismFor('ConfigMap', 'data.LIMIT')?.id).toBe(
      'application-config',
    );
    expect(mechanismFor('Deployment', 'replicas')).toBeUndefined();
  });
});

const START = '2026-12-03T09:00:00+06:00';
function poolIncident(extra: Record<string, unknown> = {}) {
  return fixture(START, edgeRows(30_000, 3000), {
    metric_series: [
      istio('source', 'payments-api', 'ledger-service', 503, 3000, 'UO', START),
      envoyCounter('upstream_rq_pending_overflow', 'ledger-service', 3000),
    ],
    log_lines: [
      accessLog(
        '2026-12-03T03:00:01.000Z',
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
        'aaaa111',
        '2026-12-03T08:40:00+06:00',
        '2026-12-03T08:45:00+06:00',
      ),
    ],
    gitops_syncs: [SYNC('aaaa111', '2026-12-03T08:46:00+06:00')],
    k8s_audit: [],
    feature_flags: [],
    ...extra,
  } as never);
}

describe('decline rules', () => {
  it('never substitutes a similar identifier for an unknown one', () => {
    const r = analyze(
      poolIncident({
        metric_series: [
          istio('source', 'payments-api', 'ledger-svc', 503, 3000, 'UO', START),
        ],
      }),
    );
    expect(r.attribution.status).toBe('NEEDS_REVIEW');
    expect(r.attribution.unknownIdentifiers).toContain('ledger-svc');
    expect(r.attribution.declineReasons.join()).toMatch(
      /refusing to substitute/,
    );
  });

  it('does not confuse fx-rates-cache with fx-rates-service', () => {
    const r = analyze(
      poolIncident({
        metric_series: [
          istio(
            'source',
            'payments-api',
            'fx-rates-service',
            503,
            3000,
            'UO',
            START,
          ),
        ],
        log_lines: [
          accessLog(
            '2026-12-03T03:00:01.000Z',
            'payments-api',
            'outbound',
            'fx-rates-service',
            503,
            'UO',
          ),
        ],
        trace_spans: orphanTrace('payments-api', 'fx-rates-service', 503),
        git_commits: [
          {
            ...POOL_COMMIT(
              'bbbb222',
              '2026-12-03T08:40:00+06:00',
              '2026-12-03T08:45:00+06:00',
            ),
            object: 'DestinationRule/fx-rates-cache',
          },
        ],
        gitops_syncs: [SYNC('bbbb222', '2026-12-03T08:46:00+06:00')],
      }),
    );
    expect(r.attribution.status).toBe('NEEDS_REVIEW');
    expect(r.candidates[0]).toMatchObject({
      target: 'fx-rates-cache',
      verdict: 'ruled-out',
    });
  });

  it('declines when two changes explain the same failures equally', () => {
    const twin = {
      ...POOL_COMMIT(
        'cccc333',
        '2026-12-03T08:41:00+06:00',
        '2026-12-03T08:44:00+06:00',
      ),
      object: 'DestinationRule/ledger-service-canary',
    };
    const r = analyze(
      poolIncident({
        git_commits: [
          POOL_COMMIT(
            'aaaa111',
            '2026-12-03T08:40:00+06:00',
            '2026-12-03T08:45:00+06:00',
          ),
          twin,
        ],
        gitops_syncs: [
          SYNC('aaaa111', '2026-12-03T08:46:00+06:00'),
          SYNC('cccc333', '2026-12-03T08:47:00+06:00'),
        ],
      }),
    );
    expect(r.attribution.status).toBe('NEEDS_REVIEW');
    expect(r.attribution.declineReasons.join()).toMatch(/no discriminator/);
  });

  it('rules out a change that relaxes the limit', () => {
    const r = analyze(
      poolIncident({
        git_commits: [
          {
            ...POOL_COMMIT(
              'dddd444',
              '2026-12-03T08:40:00+06:00',
              '2026-12-03T08:45:00+06:00',
            ),
            changes: [
              {
                field: 'trafficPolicy.connectionPool.tcp.maxConnections',
                old: 20,
                new: 200,
              },
            ],
          },
        ],
        gitops_syncs: [SYNC('dddd444', '2026-12-03T08:46:00+06:00')],
      }),
    );
    expect(r.candidates[0].reason).toMatch(/relaxes/);
    expect(r.attribution.status).toBe('NEEDS_REVIEW');
  });

  it('rules out a change that took effect after failures began', () => {
    const r = analyze(
      poolIncident({
        gitops_syncs: [SYNC('aaaa111', '2026-12-03T09:10:00+06:00')],
      }),
    );
    expect(r.candidates[0].reason).toMatch(/after failures began/);
  });
});

describe('alert grouping', () => {
  it('keeps unrelated alert clusters as separate incidents', () => {
    const t = Date.parse(START);
    const groups = groupAlerts(
      [
        { service: 'a', at: t },
        { service: 'b', at: t + 1000 },
        { service: 'x', at: t + 2000 },
        { service: 'z', at: t + 600_000 },
      ],
      [{ caller: 'b', callee: 'a' }],
      60,
    );
    expect(groups.map((g) => g.root)).toEqual(['a', 'x', 'z']);
    expect(groups[0].symptoms).toEqual(['b']);
  });
});
