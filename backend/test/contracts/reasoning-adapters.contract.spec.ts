import { afterEach, describe, expect, it } from 'vitest';
import type { Evidence } from '../../src/domain/entities/observation.entity.js';
import { runBoundedAgentLoop } from '../../src/domain/agent/loop.js';
import { DeterministicRulesReasoningAdapter } from '../../src/adapters/driven/reasoning/deterministic-rules.adapter.js';
import { FaultReasoningAdapter } from '../../src/adapters/driven/reasoning/fault.adapter.js';
import { LlmCircuitBreakerReasoningAdapter } from '../../src/adapters/driven/reasoning/llm-circuit-breaker.adapter.js';
import { buildReasoningAdapter } from '../../src/reasoning.module.js';

const EVIDENCE: Evidence[] = [
  {
    id: 'EV-MET-001',
    source: 'prometheus',
    timestamp: '2026-12-03T02:05:10+06:00',
    attributes: {
      controlPlaneObject: 'DestinationRule/ledger-service',
      field: 'trafficPolicy.connectionPool.tcp.maxConnections',
      commit: 'a41f9c2',
    },
  },
];

describe('Reasoning Port Contract & Circuit Breaker / Live Swap', () => {
  const prevAdapter = process.env.REASONING_ADAPTER;

  afterEach(() => {
    if (prevAdapter === undefined) delete process.env.REASONING_ADAPTER;
    else process.env.REASONING_ADAPTER = prevAdapter;
  });

  it('Circuit Breaker opens on LLM outage and seamlessly falls back to Deterministic Rules', async () => {
    let clockMs = 10_000;
    let llmAttempts = 0;

    const llmWithBreaker = new LlmCircuitBreakerReasoningAdapter({
      failureThreshold: 2,
      cooldownMs: 30_000,
      retryBudget: 0,
      now: () => clockMs,
      invoker: async () => {
        llmAttempts += 1;
        throw new Error('Simulated LLM upstream 503 outage');
      },
    });

    const result = await runBoundedAgentLoop({
      runId: 'AGT-cb-test',
      incidentId: 'INC-cb-01',
      service: 'payments-api',
      autonomy: 'L1',
      evidence: EVIDENCE,
      reasoning: llmWithBreaker,
      now: () => {
        clockMs += 50;
        return clockMs;
      },
      isKillSwitchActive: () => false,
    });

    // Breaker tripped after 2 consecutive failures; steps 3–5 went directly to Rules fallback without hitting LLM.
    expect(llmAttempts).toBe(2);
    expect(result.outcome).toBe('COMPLETED');
    expect(result.adapter.circuitState).toBe('OPEN');
    expect(result.adapter.fallbackActive).toBe(true);
    expect(result.proposals.attribution?.controlPlaneObject).toBe(
      'DestinationRule/ledger-service',
    );
  });

  it('Live Adapter Swap: changing only REASONING_ADAPTER swaps between rules, llm, and fault without code changes', () => {
    process.env.REASONING_ADAPTER = 'rules';
    expect(buildReasoningAdapter()).toBeInstanceOf(
      DeterministicRulesReasoningAdapter,
    );

    process.env.REASONING_ADAPTER = 'llm';
    expect(buildReasoningAdapter()).toBeInstanceOf(
      LlmCircuitBreakerReasoningAdapter,
    );

    process.env.REASONING_ADAPTER = 'fault';
    expect(buildReasoningAdapter()).toBeInstanceOf(FaultReasoningAdapter);
  });
});
