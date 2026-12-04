import { describe, expect, it } from 'vitest';
import { MetaObservabilityCore } from '../../../src/domain/observability/meta.js';
import { OtelSelfTelemetryAdapter } from '../../../src/adapters/driven/observability/otel-self-telemetry.adapter.js';

describe('Phase 8 — Meta-Observability (R13, Section 14B)', () => {
  it('computes platform SLO, p95 latency, degraded mode, and Dead-Mans Switch fire/recovery', () => {
    const t0 = Date.parse('2026-12-03T02:00:00Z');
    const core = new MetaObservabilityCore(t0);

    for (let i = 0; i < 10; i += 1) {
      core.recordSpan({
        traceId: `t${i}`,
        spanId: `s${i}`,
        kind: 'http',
        name: 'GET /services',
        status: 'OK',
        durationMs: 20 + i * 5,
        startedAt: new Date(t0 + i * 100).toISOString(),
        endedAt: new Date(t0 + i * 100 + 20).toISOString(),
        attributes: {},
      });
    }

    const healthy = core.evaluate({
      nowMs: t0 + 5_000,
      workerHeartbeatAgeMs: 2_000,
      queueDepth: 0,
      oldestQueueAgeMs: 0,
      llmFallbackActive: false,
      telemetryDegraded: false,
    });
    expect(healthy.platformSlo.status).toBe('HEALTHY');
    expect(healthy.platformSlo.availabilitySli).toBe(1);
    expect(healthy.platformSlo.p95Ms).toBeGreaterThan(0);
    expect(healthy.deadMansSwitch.state).toBe('ALIVE');

    // Silent past 2x heartbeat interval (30s) -> Dead-Man's Switch fires; LLM fallback -> DEGRADED.
    const stalled = core.evaluate({
      nowMs: t0 + 45_000,
      workerHeartbeatAgeMs: 2_000,
      queueDepth: 0,
      oldestQueueAgeMs: 0,
      llmFallbackActive: true,
      telemetryDegraded: false,
    });
    expect(stalled.deadMansSwitch.state).toBe('FIRING');
    expect(stalled.platformSlo.status).toBe('DEGRADED');
    expect(stalled.platformSlo.degradedReasons.length).toBeGreaterThan(0);

    // Heartbeat resumes -> Dead-Man's Switch returns to ALIVE.
    core.touchDeadMansSwitch(t0 + 46_000, 'worker.heartbeat');
    const recovered = core.evaluate({
      nowMs: t0 + 47_000,
      workerHeartbeatAgeMs: 1_000,
      queueDepth: 0,
      oldestQueueAgeMs: 0,
      llmFallbackActive: false,
      telemetryDegraded: false,
    });
    expect(recovered.deadMansSwitch.state).toBe('ALIVE');
    expect(recovered.platformSlo.status).toBe('HEALTHY');
  });

  it('fires and clears all 3 mandatory 14B/R13 alerts with transition evidence', () => {
    const t0 = Date.parse('2026-12-03T02:00:00Z');
    const core = new MetaObservabilityCore(t0);

    // Fire all 3 alerts:
    core.recordObservedBurn(142, 'Scenario A 14.2% error rate');
    core.recordControllerRevert(
      'Argo CD self-heal reverted patch on DestinationRule/ledger-service',
    );
    const firing = core.evaluate({
      nowMs: t0 + 10_000,
      workerHeartbeatAgeMs: 25_000,
      queueDepth: 4,
      oldestQueueAgeMs: 45_000,
      llmFallbackActive: false,
      telemetryDegraded: false,
    });
    for (const alert of firing.alerts) {
      expect(alert.state).toBe('FIRING');
      expect(alert.transitions.some((tr) => tr.state === 'FIRING')).toBe(true);
    }

    // Clear all 3 alerts:
    core.recordObservedBurn(0.7, 'Recovered below 14.4x');
    core.clearControllerRevert('Git Revert PR synced cleanly');
    const cleared = core.evaluate({
      nowMs: t0 + 20_000,
      workerHeartbeatAgeMs: 2_000,
      queueDepth: 0,
      oldestQueueAgeMs: 0,
      llmFallbackActive: false,
      telemetryDegraded: false,
    });
    for (const alert of cleared.alerts) {
      expect(alert.state).toBe('RESOLVED');
      expect(alert.transitions.at(-1)?.state).toBe('RESOLVED');
    }

    // Verify Prometheus text exposition contains all 3 alert series & dead-man's switch.
    const prom = core.formatPrometheus({
      nowMs: t0 + 20_000,
      workerHeartbeatAgeMs: 2_000,
      queueDepth: 0,
      oldestQueueAgeMs: 0,
      llmFallbackActive: false,
      telemetryDegraded: false,
    });
    expect(prom).toContain('cha_bagan_platform_deadmans_switch_alive 1');
    expect(prom).toContain(
      'cha_bagan_platform_alert_firing{alert="IndicatorPageBurnThreshold"',
    );
    expect(prom).toContain(
      'cha_bagan_platform_alert_firing{alert="WorkerStallOrQueueAgeExceeded"',
    );
    expect(prom).toContain(
      'cha_bagan_platform_alert_firing{alert="SelfHealingControllerRevertedPlatformAction"',
    );
  });

  it('OtelSelfTelemetryAdapter records stage/tool/LLM spans and stays non-blocking when collector is absent', () => {
    const adapter = new OtelSelfTelemetryAdapter();
    adapter.recordSpan({
      kind: 'stage',
      name: 'Attribute',
      status: 'OK',
      durationMs: 45,
      startedAt: '2026-12-03T02:05:00.000Z',
      endedAt: '2026-12-03T02:05:00.045Z',
      attributes: { service: 'payments-api' },
    });
    adapter.recordLlmCall({
      durationMs: 820,
      tokens: 774,
      fallback: false,
      ok: true,
      model: 'gemini-flash-lite-latest',
    });
    adapter.recordActionOutcome(true);
    adapter.recordLog({
      timestamp: '2026-12-03T02:05:01.000Z',
      severity: 'INFO',
      body: 'Stage Attribute completed',
      attributes: {},
    });

    const snap = adapter.snapshot({
      nowMs: Date.now(),
      workerHeartbeatAgeMs: 1_000,
      queueDepth: 0,
      oldestQueueAgeMs: 0,
      llmFallbackActive: false,
      telemetryDegraded: false,
    }) as {
      counters: { llmCallsTotal: number; llmTokensTotal: number; actionsSucceeded: number };
      recentSpans: unknown[];
    };
    expect(snap.counters.llmCallsTotal).toBe(1);
    expect(snap.counters.llmTokensTotal).toBe(774);
    expect(snap.counters.actionsSucceeded).toBe(1);
    expect(snap.recentSpans.length).toBe(2);
  });
});
