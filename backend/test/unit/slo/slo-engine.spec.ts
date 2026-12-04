import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { sloConfig, sloPolicy } from '../../../src/config/config.loader.js';
import type {
  AppendCommand,
  AuditStore,
} from '../../../src/domain/ports/driven/audit-store.port.js';
import type {
  Fields,
  RecordedEvent,
} from '../../../src/domain/entities/audit-event.entity.js';
import { counterIncreases } from '../../../src/domain/slo/counters.js';
import {
  activeCanary,
  isBad,
  localRateLimit,
  retries,
} from '../../../src/domain/slo/exclusions.js';
import { openSlo, prometheusRules } from '../../../src/domain/slo/export.js';
import { percentile } from '../../../src/domain/slo/segments.js';
import { persistFixture } from '../../../src/domain/use-cases/fixture-history.js';
import {
  evaluateStream,
  StreamNotFoundError,
} from '../../../src/domain/use-cases/slo-evaluation.js';
import { decode, policy, scenarioA } from '../../support/scenarios.js';
import { stringify } from 'yaml';

describe('exclusion specifications', () => {
  it('recognise canary, mesh rate limit and retry evidence from fields or labels', () => {
    expect(activeCanary.isSatisfiedBy({ is_canary: true })).toBe(true);
    expect(activeCanary.isSatisfiedBy({ rollout: 'canary' })).toBe(true);
    expect(activeCanary.isSatisfiedBy({ is_canary: 'false' })).toBe(false);
    expect(localRateLimit.isSatisfiedBy({ response_flags: 'RL' })).toBe(true);
    expect(localRateLimit.isSatisfiedBy({ mesh_rejected: 'true' })).toBe(true);
    // An application 429 with mesh_rejected=false is user-visible, not shed.
    expect(
      localRateLimit.isSatisfiedBy({ status_code: 429, mesh_rejected: false }),
    ).toBe(false);
    expect(retries.isSatisfiedBy({ attempt_number: 2 })).toBe(true);
    expect(retries.isSatisfiedBy({ attempt_number: '1' })).toBe(false);
  });

  it('classify user-visible failures by outcome, then status', () => {
    expect(isBad({ outcome: 'success' })).toBe(false);
    expect(isBad({ outcome: 'error' })).toBe(true);
    expect(isBad({ response_code: '503' })).toBe(true);
    expect(isBad({ response_code: 404 })).toBe(false);
  });
});

describe('counter increases', () => {
  it('treats a decrease as a reset and keeps the post-reset value', () => {
    const at = (m: number) => Date.parse('2026-12-03T00:00:00Z') + m * 60_000;
    const r = counterIncreases(
      [
        { timestamp: at(0), labels: { s: 'a' }, total: 100, bad: 1 },
        { timestamp: at(1), labels: { s: 'a' }, total: 150, bad: 2 },
        { timestamp: at(2), labels: { s: 'a' }, total: 20, bad: 0 },
      ],
      { intervalSeconds: 60, gapToleranceIntervals: 2 },
    );
    expect(r.records.map((x) => [x.total, x.bad])).toEqual([
      [50, 1],
      [20, 0],
    ]);
    expect(r.resets).toHaveLength(1);
    expect(r.noDataAlert.firing).toBe(false);
  });

  it('raises a no-data alert when samples stop', () => {
    const r = counterIncreases(
      [{ timestamp: 0, labels: {}, total: 1, bad: 0 }],
      { intervalSeconds: 60, gapToleranceIntervals: 2, end: 10 * 60_000 },
    );
    expect(r.noDataAlert).toMatchObject({ firing: true });
  });
});

describe('export', () => {
  const p = policy();
  it('produces an OpenSLO v1 SLO with the configured target and window', () => {
    const doc = openSlo(p) as Fields;
    expect(doc).toMatchObject({
      apiVersion: 'openslo/v1',
      kind: 'SLO',
      spec: {
        timeWindow: [{ duration: '30d', isRolling: true }],
        budgetingMethod: 'Occurrences',
        objectives: [{ target: 0.999 }],
      },
    });
    expect(stringify(doc)).toContain('rollout!="canary"');
  });

  it('produces one ANDed multi-window alert per tier and a no-data alert', () => {
    const doc = parse(stringify(prometheusRules(p)));
    const alerts = doc.groups[1].rules;
    expect(alerts).toHaveLength(5);
    expect(alerts[0].expr).toBe(
      'gateway_edge:slo_errors_per_request:ratio_rate1h > (14.4 * 0.001) and gateway_edge:slo_errors_per_request:ratio_rate5m > (14.4 * 0.001)',
    );
    expect(alerts[4].alert).toBe('gateway_edge_SLINoData');
    expect(doc.groups[0].rules.map((r: Fields) => r.record)).toHaveLength(7);
  });
});

it('computes the nearest-rank p99', () => {
  expect(
    percentile(
      [...Array(100).keys()].map((i) => i + 1),
      0.99,
    ),
  ).toBe(99);
  expect(percentile([], 0.99)).toBeNull();
});

it('loads the repository SLO configuration into a policy', () => {
  const config = sloConfig();
  expect(config.tiers).toHaveLength(4);
  const p = sloPolicy('gateway-edge', 0.99, true);
  expect(p).toMatchObject({
    service: 'gateway-edge',
    objective: 0.99,
    history: 'assume-clean',
  });
  expect(p).not.toHaveProperty('services');
});

class MemoryStore implements AuditStore {
  streams = new Map<string, RecordedEvent[]>();
  appends = 0;
  async append(c: AppendCommand) {
    this.appends++;
    const list = this.streams.get(c.stream) ?? [];
    for (const e of c.events)
      list.push({ ...e, version: list.length + 1, recordedAt: new Date() });
    this.streams.set(c.stream, JSON.parse(JSON.stringify(list)));
    return c.result;
  }
  async read(stream: string) {
    return this.streams.get(stream) ?? [];
  }
}

describe('evaluation from the event store', () => {
  it('replays stored events and re-evaluates under a new objective without re-importing', async () => {
    const store = new MemoryStore();
    const { observations, evidence } = decode(scenarioA());
    const { stream } = await persistFixture(
      {
        source: 'simulated/scenario-A.compact.json',
        digest: 'd',
        evidence,
        observations,
      },
      store,
    );
    const first = await evaluateStream(store, stream as string, policy());
    const second = await evaluateStream(
      store,
      stream as string,
      policy({ objective: 0.99 }),
    );
    expect(store.appends).toBe(1);
    expect(first.requestPath!.burnRate).toBeCloseTo(142, 2);
    expect(second.requestPath!.burnRate).toBeCloseTo(14.2, 2);
    expect(second.requestPath!.total).toBe(30_000);
  });

  it('rejects an unknown stream', async () => {
    await expect(
      evaluateStream(new MemoryStore(), 'nope', policy()),
    ).rejects.toBeInstanceOf(StreamNotFoundError);
  });
});
