import { describe, expect, it } from 'vitest';
import {
  IngestLedger,
  modeFor,
  outageLabels,
  projectHealth,
  SourceHealthTracker,
  type ProbeResult,
} from '../../../src/domain/correlation/collect-health.js';
import {
  collectEvidence,
  healthStatus,
  HEALTH_STREAM,
  recordProbe,
} from '../../../src/domain/use-cases/collect-correlate.js';
import { MemoryStore } from '../../support/memory-store.js';

const T0 = Date.parse('2026-12-03T02:00:00Z');
const all = (ok: Record<string, boolean>): ProbeResult[] =>
  Object.entries(ok).map(([source, v]) => ({
    source,
    ok: v,
    detail: v ? undefined : 'ECONNREFUSED',
  }));

/** Probe every 15 s for 4 minutes; the collector is down from t=60 s to t=150 s (90 s). */
async function simulateOutage(store: MemoryStore) {
  let now = T0;
  const clock = { now: () => new Date(now) };
  const tracker = new SourceHealthTracker(new Set(), 2);
  const modes: string[] = [];
  for (let t = 0; t <= 240; t += 15) {
    now = T0 + t * 1000;
    const collectorUp = t < 60 || t >= 150;
    await recordProbe(
      store,
      {
        probe: async () =>
          all({
            prometheus: true,
            collector: collectorUp,
            loki: true,
            tempo: true,
          }),
      },
      tracker,
      clock,
    );
    modes.push((await healthStatus(store, clock)).mode);
  }
  return { modes, clock };
}

describe('90-second collector outage', () => {
  it('enters labelled degraded mode, recovers cleanly and records exactly one outage', async () => {
    const store = new MemoryStore();
    const { modes, clock } = await simulateOutage(store);
    // Debounced: two failed probes (60 s, 75 s) open the outage at 75 s.
    expect(modes.slice(0, 5)).toEqual([
      'normal',
      'normal',
      'normal',
      'normal',
      'normal',
    ]);
    expect(modes[5]).toBe('degraded');
    expect(modes.at(-1)).toBe('normal');
    const status = await healthStatus(store, clock);
    expect(status.outages).toEqual([
      {
        source: 'collector',
        start: '2026-12-03T02:01:15.000Z',
        end: '2026-12-03T02:02:30.000Z',
        durationSeconds: 75,
        reason: 'ECONNREFUSED',
      },
    ]);
    expect((await store.read(HEALTH_STREAM)).map((e) => e.type)).toEqual([
      'telemetry.source.down',
      'telemetry.source.up',
    ]);
  });

  it('labels evidence windows that overlap the outage', async () => {
    const store = new MemoryStore();
    const { clock } = await simulateOutage(store);
    const { outages } = await healthStatus(store, clock);
    expect(
      outageLabels(outages, {
        start: '2026-12-03T02:01:00Z',
        end: '2026-12-03T02:02:00Z',
      }),
    ).toHaveLength(1);
    expect(
      outageLabels(outages, {
        start: '2026-12-03T02:03:00Z',
        end: '2026-12-03T02:04:00Z',
      }),
    ).toEqual([]);
  });

  it('does not double count samples re-delivered after recovery', () => {
    const ledger = new IngestLedger();
    const sample = (t: number) => ({
      series: 'gateway-edge|503',
      timestamp: T0 + t * 1000,
      value: 1,
    });
    // Before the outage: samples every 15 s up to t=45.
    const before = [0, 15, 30, 45].map(sample);
    expect(ledger.accept(before).accepted).toHaveLength(4);
    // After recovery the sender flushes its buffer, overlapping the last pre-outage poll,
    // and the next range query overlaps again.
    const flush = [30, 45, 60, 75, 90, 105, 120, 135].map(sample);
    const nextPoll = [120, 135, 150, 165].map(sample);
    const a = ledger.accept(flush);
    const b = ledger.accept(nextPoll);
    expect(a).toMatchObject({ duplicates: 2 });
    expect(b).toMatchObject({ duplicates: 2 });
    expect(ledger.totals).toEqual({ accepted: 12, duplicates: 4 });
  });
});

describe('collect modes', () => {
  it('is read-only only when both metric paths are down', () => {
    expect(modeFor(['collector']).mode).toBe('degraded');
    expect(modeFor(['prometheus']).labels[0]).toMatch(
      /served from the collector export/,
    );
    expect(modeFor(['prometheus', 'collector']).mode).toBe('read-only');
    expect(modeFor([]).mode).toBe('normal');
  });

  it('a restarted prober resumes from the persisted projection', () => {
    const events = [
      {
        type: 'telemetry.source.down',
        payload: { source: 'tempo', at: '2026-12-03T02:00:00Z', reason: 'x' },
      },
    ];
    const projection = projectHealth(events, new Date('2026-12-03T02:00:30Z'));
    expect(projection.down).toEqual(['tempo']);
    expect(projection.outages[0].durationSeconds).toBe(30);
    const tracker = new SourceHealthTracker(new Set(projection.down));
    expect(
      tracker.observe([{ source: 'tempo', ok: false }], new Date()),
    ).toEqual([]);
    expect(
      tracker.observe([{ source: 'tempo', ok: true }], new Date())[0].type,
    ).toBe('telemetry.source.up');
  });
});

it('collect stage records unavailable sources as gaps instead of failing', async () => {
  const store = new MemoryStore();
  const fail = () =>
    Promise.reject(
      new Error('READ-ONLY degraded mode: both metric paths failed'),
    );
  const out = await collectEvidence(
    {
      metrics: { queryMetrics: fail },
      logs: { queryLogs: async () => ({ records: [], gaps: [] }) },
      traces: {
        getTrace: fail,
        searchTraces: async () => ({
          records: [],
          gaps: ['tempo: no traces matched'],
        }),
      },
    },
    store,
    { now: () => new Date(T0) },
    {
      service: 'payments-api',
      window: { start: '2026-12-03T01:55:00Z', end: '2026-12-03T02:00:00Z' },
      traceId: 'a'.repeat(32),
    },
  );
  expect(out.mode).toBe('normal');
  expect(out.gaps).toEqual([
    'metrics unavailable: READ-ONLY degraded mode: both metric paths failed',
    'tempo: no traces matched',
    'traces unavailable: READ-ONLY degraded mode: both metric paths failed',
  ]);
});
