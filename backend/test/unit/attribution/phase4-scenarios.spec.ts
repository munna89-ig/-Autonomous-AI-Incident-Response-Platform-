import { describe, expect, it } from 'vitest';
import {
  analyze,
  scenarioA,
  scenarioE,
  scenarioI,
  scenarioJ,
  scenarioK,
  scenarioL,
  scenarioO,
  scenarioP,
} from '../../support/phase4-scenarios.js';

describe('Phase 4 scenario A: connection pool collapse', () => {
  const r = analyze(scenarioA());

  it('classifies the failures as UO at reporter=source toward ledger-service', () => {
    expect(r.failureModes.dominant).toMatchObject({
      destination: 'ledger-service',
      mode: 'UO',
    });
    const ledger = r.failureModes.destinations[0];
    expect(ledger.service).toBe('ledger-service');
    expect(ledger.meshAtSourceOnly).toBe(4260);
    expect(ledger.genuineAtBothReporters).toBe(0);
    const payments = r.failureModes.destinations.find(
      (d) => d.service === 'payments-api',
    )!;
    expect(payments.propagatedFrom).toBe('ledger-service');
    expect(payments.finding).toMatch(/victim/);
  });

  it('attributes DestinationRule/ledger-service maxConnections 200 -> 20 (a41f9c2)', () => {
    expect(r.attribution.status).toBe('ATTRIBUTED');
    const cause = r.attribution.cause!;
    expect(cause.kind).toBe('change');
    if (cause.kind !== 'change') return;
    expect(cause.change.id).toBe('a41f9c2');
    expect(cause.change.object).toBe('DestinationRule/ledger-service');
    expect(cause.change.fields).toContain(
      'trafficPolicy.connectionPool.tcp.maxConnections 200 -> 20',
    );
    expect(cause.change.fields.join()).toMatch(
      /http1MaxPendingRequests 1024 -> 32/,
    );
    expect(cause.mechanism).toBe('connection-pool-max-connections');
  });

  it('cites upstream_cx_overflow and upstream_rq_pending_overflow plus metric, log and trace evidence', () => {
    const kinds = new Set(r.attribution.evidence.map((e) => e.kind));
    for (const k of ['change', 'counter', 'metric', 'log', 'trace'])
      expect(kinds).toContain(k);
    const counters = r.attribution.evidence
      .filter((e) => e.kind === 'counter')
      .map((e) => e.detail);
    expect(counters.join()).toMatch(/upstream_cx_overflow/);
    expect(counters.join()).toMatch(/upstream_rq_pending_overflow/);
    expect(
      r.attribution.evidence.every((e) =>
        e.link?.startsWith('/attribution/evidence'),
      ),
    ).toBe(true);
  });

  it('records author, merger and the GitOps bot separately, with commit/merge/sync times in UTC and UTC+6', () => {
    const cause = r.attribution.cause!;
    if (cause.kind !== 'change') throw new Error('expected change');
    expect(cause.change.principals).toEqual(
      expect.arrayContaining([
        { name: 'rafiq.hasan', kind: 'human', role: 'author' },
        { name: 'nadia.karim', kind: 'human', role: 'merger' },
        { name: 'automated', kind: 'bot', role: 'applied-by' },
      ]),
    );
    expect(cause.change.times.committed?.bst).toBe('2026-12-03T01:58:10+06:00');
    expect(cause.change.times.merged?.utc).toBe('2026-12-02T20:00:30.000Z');
    expect(cause.change.times.synced?.bst).toBe('2026-12-03T02:01:00+06:00');
  });

  it('merges the Kubernetes audit record of the same patch and classifies its service account', () => {
    const top = r.candidates[0];
    expect(top.corroboratedBy).toContain('k8s-audit:audit-7781');
    const audit = r.changeHistory.events.find((e) => e.source === 'k8s-audit')!;
    expect(audit.actor?.kind).toBe('service-account');
  });

  it('rules out payments-api (the victim) and the unrelated later commit', () => {
    const reasons = r.attribution.ruledOut.map(
      (x) => `${x.hypothesis} | ${x.reason}`,
    );
    expect(reasons.join('\n')).toMatch(/payments-api is broken.*victim/s);
    expect(reasons.join('\n')).toMatch(
      /9b1e3d0.*after failures began|9b1e3d0.*observed none/s,
    );
    expect(r.changeHistory.searched.every((s) => s.searched)).toBe(true);
  });

  it('is SEV-1 from the measured 142x burn, with blast radius up to the edge', () => {
    expect(r.severity.level).toBe('SEV-1');
    expect(r.severity.burnRate).toBeCloseTo(142, 0);
    expect(r.blastRadius.origin).toBe('ledger-service');
    expect(r.blastRadius.services.map((s) => s.service)).toEqual(
      expect.arrayContaining([
        'ledger-service',
        'payments-api',
        'gateway-edge',
      ]),
    );
    expect(r.blastRadius.journeys).toEqual([
      { route: '/v1/payments/charge', journey: 'Card payment checkout' },
    ]);
    expect(r.blastRadius.errorRates.userVisible).toBeCloseTo(0.142, 6);
    expect(r.blastRadius.errorRates.internal).toBeCloseTo(0.142, 6);
  });
});

describe('Phase 4 scenario E: one pod crashed', () => {
  const r = analyze(scenarioE());
  it('raises SEV-2 naming the crashed pod with no budget burn', () => {
    expect(r.severity.level).toBe('SEV-2');
    expect(r.severity.burnRate!).toBeLessThan(1);
    expect(r.severity.reasons.join()).toMatch(/payments-api-7d9f8c-d4/);
    expect(r.attribution.cause).toMatchObject({
      kind: 'pod-failure',
      pods: ['payments-api-7d9f8c-d4'],
      reason: 'CrashLoopBackOff',
    });
  });
  it('limits the blast radius to that replica', () => {
    expect(r.blastRadius.replicas).toEqual({
      scope: 'replica',
      pods: ['payments-api-7d9f8c-d4'],
      of: 6,
    });
    expect(r.blastRadius.summary).toMatch(/1 of 6 replicas/);
  });
});

describe('Phase 4 scenario I: two changes six minutes apart', () => {
  it('ranks both and attributes the pool when UO appears only at reporter=source', () => {
    const r = analyze(scenarioI('pool'));
    expect(r.candidates).toHaveLength(2);
    expect(r.candidates[0].change.id).toBe('d00d2a7');
    expect(r.candidates[0].verdict).toBe('attributed');
    const app = r.candidates.find((c) => c.change.id === 'c0ffee1')!;
    expect(app.verdict).toBe('ruled-out');
    expect(app.reason).toMatch(/at both reporters/);
    expect(app.reason).toMatch(
      /Discriminator: observed upstream overflow \(UO\)/,
    );
    expect(r.attribution.discriminator).toMatch(/UO at reporter=source only/);
  });
  it('attributes the app deploy when the same changes meet genuine 503 at both reporters', () => {
    const r = analyze(scenarioI('app'));
    expect(r.attribution.status).toBe('ATTRIBUTED');
    expect(r.candidates[0].change.id).toBe('c0ffee1');
    const pool = r.candidates.find((c) => c.change.id === 'd00d2a7')!;
    expect(pool.verdict).toBe('ruled-out');
  });
});

describe('Phase 4 scenario J: delayed effect', () => {
  const r = analyze(scenarioJ());
  it('attributes the 3-hour-old pool cut by mechanism and rules out the 5-minute-old commit', () => {
    expect(r.attribution.status).toBe('ATTRIBUTED');
    expect(r.candidates[0].change.id).toBe('e3b0c44');
    const recent = r.candidates.find((c) => c.change.id === '5f2a9d1')!;
    expect(recent.verdict).toBe('ruled-out');
    expect(recent.reason).toMatch(/URX/);
    expect(
      r.attribution.ruledOut.some((x) => x.hypothesis.includes('5f2a9d1')),
    ).toBe(true);
  });
});

describe('Phase 4 scenario K: change outside Git', () => {
  const r = analyze(scenarioK());
  it('finds the flag flip and lists all four searched sources', () => {
    expect(r.attribution.status).toBe('ATTRIBUTED');
    const cause = r.attribution.cause!;
    if (cause.kind !== 'change') throw new Error('expected change');
    expect(cause.change.source).toBe('feature-flag');
    expect(cause.change.object).toBe('FeatureFlag/ledger-strict-idempotency');
    expect(cause.change.principals[0]).toMatchObject({ kind: 'human' });
    expect(r.changeHistory.searched.map((s) => [s.source, s.searched])).toEqual(
      [
        ['git', true],
        ['gitops', true],
        ['k8s-audit', true],
        ['feature-flag', true],
      ],
    );
  });
});

describe('Phase 4 scenario L: cause outside the mesh', () => {
  const r = analyze(scenarioL());
  it('names the upstream database and exonerates mesh configuration', () => {
    expect(r.attribution.status).toBe('ATTRIBUTED');
    expect(r.attribution.cause).toMatchObject({
      kind: 'upstream-dependency',
      service: 'ledger-service',
      dependency: 'ledger-postgres',
      system: 'postgresql',
    });
    expect(r.attribution.ruledOut[0].reason).toMatch(
      /genuine 5xx at both reporters/,
    );
    const cache = r.candidates.find((c) => c.change.id === '77aa001')!;
    expect(cache.verdict).toBe('ruled-out');
    expect(cache.target).toBe('fx-rates-cache');
  });
});

describe('Phase 4 scenario O: alert storm', () => {
  const o = scenarioO();
  const r = analyze(o.data, { services: o.services });
  it('correlates 15 alerting services into one incident with one upstream root', () => {
    expect(r.alertCorrelation?.services).toBe(15);
    expect(r.alertCorrelation?.incidents).toHaveLength(1);
    expect(r.alertCorrelation?.incidents[0]).toMatchObject({
      root: 'ledger-service',
      services: 15,
    });
    expect(r.attribution.status).toBe('ATTRIBUTED');
    expect(r.blastRadius.origin).toBe('ledger-service');
  });
});

describe('Phase 4 scenario P: blind spot', () => {
  const r = analyze(scenarioP());
  it('returns NEEDS_REVIEW listing exactly what is missing', () => {
    expect(r.attribution.status).toBe('NEEDS_REVIEW');
    const missing = r.attribution.missingEvidence.join('\n');
    expect(missing).toMatch(/traces/);
    expect(missing).toMatch(/scrape gap/);
    expect(missing).toMatch(/deadbee.*rewritten/);
    expect(r.attribution.declineReasons.join()).toMatch(
      /neither a log line nor a trace span/,
    );
    expect(r.attribution.declineReasons.join()).toMatch(
      /history was rewritten/,
    );
    expect(r.attribution.ruledOut.length).toBeGreaterThan(0);
  });
  it('does not guess severity without a measurable SLI', () => {
    expect(r.severity.level).toBe('UNATTRIBUTED');
    expect(r.severity.reasons.join()).toMatch(/never inferred from log/);
  });
});
