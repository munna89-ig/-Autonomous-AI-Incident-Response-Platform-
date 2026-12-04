import { describe, expect, it } from 'vitest';
import { evaluateSlo } from '../../../src/domain/slo/evaluate.js';
import {
  countersFixture,
  decode,
  N_ROUTES,
  policy,
  scenarioA,
  scenarioB,
  scenarioC,
  scenarioD,
  scenarioN,
} from '../../support/scenarios.js';

const evaluate = (fixture: ReturnType<typeof scenarioA>, p = policy()) =>
  evaluateSlo(decode(fixture), p);

describe('Scenario A: edge SLI and multi-window ladder (P1 errata)', () => {
  const report = evaluate(scenarioA(true));
  const req = report.requestPath!;

  it('computes 4,260 / 30,000 = 14.2% at gateway-edge, a 142x burn', () => {
    expect(req.total).toBe(30_000);
    expect(req.bad).toBe(4260);
    expect(req.errorRate).toBeCloseTo(0.142, 6);
    expect(req.burnRate).toBeCloseTo(142, 2);
  });

  it('a 5-minute fixture with a clean prior 55 min gives a 1h burn of 11.8x (< 14.4x)', () => {
    const tier1 = req.ladder.tiers[0];
    expect(tier1.long.burnRate).toBeCloseTo(11.8333, 3);
    expect(tier1.long.assumedCleanMinutes).toBe(55);
    expect(tier1.short.burnRate).toBeCloseTo(142, 2);
    expect(tier1.singleWindowFiring).toBe(true);
    expect(tier1.multiWindowFiring).toBe(false);
    expect(report.assumptions.join(' ')).toMatch(/assume a clean history/);
  });

  it('labels the four tiers with their threshold and time to exhaust the budget', () => {
    expect(
      req.ladder.tiers.map((t) => [
        t.longMinutes,
        t.shortMinutes,
        t.threshold,
        t.exhaustsBudgetInDays,
      ]),
    ).toEqual([
      [60, 5, 14.4, 2.08],
      [360, 30, 6, 5],
      [1440, 120, 3, 10],
      [4320, 360, 1, 30],
    ]);
  });

  it('marks long windows insufficient instead of assuming when history is observed-only', () => {
    const r = evaluate(scenarioA(), policy({ history: 'observed-only' }));
    const t = r.requestPath!.ladder.tiers[0];
    expect(t.insufficientHistory).toBe(true);
    expect(t.multiWindowFiring).toBe(false);
    expect(t.long.burnRate).toBeCloseTo(142, 2);
  });

  it('reports remaining budget and both budgeting methods', () => {
    expect(req.errorBudget!.consumedFraction).toBeCloseTo(4260 / 259_200, 6);
    expect(req.budgetingMethods.occurrences.sli).toBeCloseTo(0.858, 6);
    expect(req.budgetingMethods.timeslices).toMatchObject({
      goodSlices: 0,
      totalSlices: 5,
      sli: 0,
    });
  });

  it('computes the same SLI independently from metric series', () => {
    expect(report.metricPath!.total).toBe(30_000);
    expect(report.metricPath!.errorRate).toBeCloseTo(0.142, 6);
    expect(report.pathAgreement!.absoluteDelta).toBe(0);
  });
});

describe('Scenario B: canary is failing', () => {
  const report = evaluate(scenarioB());
  const req = report.requestPath!;
  const canary = req.exclusions.find((e) => e.rule === 'activeCanary')!;

  it('excludes 4,242 failing canary requests and explains the rule', () => {
    expect(canary.removed).toBe(4242);
    expect(canary.removedBad).toBe(4242);
    expect(canary.explanation).toBe('removed 4242 requests: rollout = canary');
  });

  it('keeps the stable edge error at 18 / 25,758 = 0.07%, a 0.7x burn with no page', () => {
    expect(req.total).toBe(25_758);
    expect(req.bad).toBe(18);
    expect(req.errorRate! * 100).toBeCloseTo(0.07, 2);
    expect(req.burnRate).toBeCloseTo(0.7, 1);
    expect(req.ladder.firing).toBe(false);
    expect(req.ladder.tiers.some((t) => t.singleWindowFiring)).toBe(false);
    expect(report.status).toBe('WITHIN_POLICY');
  });

  it('shows the raw 14.2%, the SLI without the canary rule and canary health separately', () => {
    expect(req.raw.errorRate).toBeCloseTo(0.142, 6);
    expect(canary.errorRateWithoutThisExclusion).toBeCloseTo(0.142, 6);
    expect(canary.burnRateWithoutThisExclusion).toBeCloseTo(142, 2);
    expect(report.canaryHealth).toEqual({
      requests: 4242,
      errors: 4242,
      errorRate: 1,
    });
  });
});

describe('Scenario C: mesh is shedding', () => {
  const report = evaluate(scenarioC());
  const req = report.requestPath!;
  const rl = req.exclusions.find((e) => e.rule === 'localRateLimit')!;

  it('excludes and counts 9,000 local rate-limit 429s', () => {
    expect(rl.removed).toBe(9000);
    expect(rl.explanation).toMatch(
      /^removed 9000 requests: mesh local rate limit/,
    );
  });

  it('reports user-visible error separately from the shed rate', () => {
    expect(req.total).toBe(21_000);
    expect(req.errorRate).toBeCloseTo(0.001, 6);
    expect(report.shedRate).toBeCloseTo(0.3, 6);
    expect(rl.errorRateWithoutThisExclusion).toBeCloseTo(9021 / 30_000, 6);
  });
});

describe('Scenario D: retries amplified it', () => {
  const report = evaluate(scenarioD());

  it('shows upstream_rq_retry and upstream_rq_total and the corrected amplification math', () => {
    expect(report.retries).toMatchObject({
      source: 'envoy upstream_rq_total / upstream_rq_retry',
      upstream_rq_total: 32_400,
      upstream_rq_retry: 2400,
      failedAttempts: 3600,
      userVisibleFailures: 1200,
      attemptsPerFailedRequest: 3,
    });
    expect(report.retries.failedAttemptRate).toBeCloseTo(0.111, 3);
    expect(report.retries.loadAmplification).toBeCloseTo(1.08, 2);
  });

  it('charges the budget only on the 4% user-visible rate', () => {
    const req = report.requestPath!;
    expect(req.total).toBe(30_000);
    expect(req.errorRate).toBeCloseTo(0.04, 6);
    expect(req.burnRate).toBeCloseTo(40, 2);
    expect(req.exclusions.find((e) => e.rule === 'retries')!.removed).toBe(
      2400,
    );
  });
});

describe('Scenario N: gray failure', () => {
  const report = evaluate(scenarioN());

  it('fires the latency SLI while availability stays within policy', () => {
    expect(report.requestPath!.errorRate).toBe(0);
    expect(report.requestPath!.ladder.firing).toBe(false);
    expect(report.latency.firing).toBe(true);
    expect(report.latency.ladder.tiers[0].multiWindowFiring).toBe(true);
  });

  it('limits the p99 degradation to the two ledger routes', () => {
    expect(report.latency.degradedRoutes).toEqual(
      [N_ROUTES[1], N_ROUTES[0]].sort(),
    );
    const kyc = report.latency.routes.find((r) => r.route === N_ROUTES[2])!;
    expect(kyc.p99).toBe(40);
    expect(kyc.degraded).toBe(false);
  });
});

describe('Changing the SLO recomputes on the same data', () => {
  it('99.9% -> 99% changes burn rate, budget and tier decisions without re-ingesting', () => {
    const data = decode(scenarioA());
    const strict = evaluateSlo(data, policy({ objective: 0.999 })).requestPath!;
    const loose = evaluateSlo(data, policy({ objective: 0.99 })).requestPath!;
    expect(strict.burnRate).toBeCloseTo(142, 2);
    expect(loose.burnRate).toBeCloseTo(14.2, 2);
    expect(strict.ladder.tiers[0].singleWindowFiring).toBe(true);
    expect(loose.ladder.tiers[0].singleWindowFiring).toBe(false);
    expect(loose.errorBudget!.remainingFraction!).toBeGreaterThan(
      strict.errorBudget!.remainingFraction!,
    );
  });

  it('disabling an exclusion changes the SLI', () => {
    const data = decode(scenarioB());
    const off = evaluateSlo(
      data,
      policy({
        exclusions: {
          activeCanary: false,
          localRateLimit: true,
          retries: true,
        },
      }),
    );
    expect(off.requestPath!.errorRate).toBeCloseTo(0.142, 6);
    expect(off.requestPath!.exclusions[0].explanation).toBe(
      'disabled: would remove 4242 requests',
    );
  });
});

describe('R8: 72h of 1-minute counters', () => {
  const { fixture, expectedTotal, expectedBad } = countersFixture();
  const report = evaluateSlo(decode(fixture), policy());
  const c = report.counters!;

  it('handles the counter reset without losing or inventing requests', () => {
    expect(c.resets).toHaveLength(1);
    expect(c.resets[0].series).toContain('M-1001');
    expect(c.total).toBe(expectedTotal);
    expect(c.bad).toBe(expectedBad);
  });

  it('detects the scrape gap and raises a no-data alert', () => {
    expect(c.scrapeGaps).toHaveLength(1);
    expect(c.scrapeGaps[0]).toMatchObject({ missingIntervals: 11 });
    expect(c.noDataAlert.firing).toBe(true);
  });

  it('catches M-1007 at 100% failure inside a healthy aggregate and guards low traffic', () => {
    expect(c.ladder.firing).toBe(false);
    const m1007 = c.perMerchant.segments.find((s) => s.key === 'M-1007')!;
    expect(m1007.errorRate).toBe(1);
    expect(c.perMerchant.hiddenInAggregate).toEqual(['M-1007']);
    expect(c.perMerchant.lowTraffic).toEqual(['M-2000']);
  });

  it('evaluates all four tiers over real history (4,320 samples = 4,319 increases)', () => {
    const t4 = c.ladder.tiers[3];
    expect(t4.long.observedMinutes).toBe(4319);
    expect(t4.long.assumedCleanMinutes).toBe(1);
    expect(
      c.ladder.tiers.slice(0, 3).every((t) => t.long.assumedCleanMinutes === 0),
    ).toBe(true);
  });
});

describe('Evidence gaps', () => {
  it('labels a missing metric path as unavailable rather than guessing', () => {
    const r = evaluate(scenarioB());
    expect(r.metricPath).toBeNull();
    expect(r.evidenceGaps).toContain('metric series unavailable');
  });
});
