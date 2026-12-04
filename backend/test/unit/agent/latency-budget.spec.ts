import { describe, expect, it } from 'vitest';
import { LatencyBudgetReasoning } from '../../../src/adapters/driven/reasoning/latency-budget.adapter.js';
import { buildReasoningAdapter } from '../../../src/reasoning.module.js';
import type {
  AgentProposal,
  Reasoning,
  ReasoningTurnInput,
} from '../../../src/domain/ports/driven/reasoning.port.js';

const turn = { step: 1 } as unknown as ReasoningTurnInput;
const slow = (ms: number, tool = 'llm_tool'): Reasoning => ({
  name: 'llm',
  propose: async () => ({ summary: 'llm', evidenceIds: [] }),
  nextTurn: () =>
    new Promise<AgentProposal>((r) => setTimeout(() => r({ tool }), ms)),
  status: () => ({ adapter: 'llm', circuitState: 'CLOSED' }),
});
const rules: Reasoning = {
  name: 'rules',
  propose: async () => ({ summary: 'rules', evidenceIds: [] }),
  nextTurn: async () => ({ tool: 'rules_tool' }),
};

describe('LatencyBudgetReasoning', () => {
  it('uses the model while within budget', async () => {
    const r = new LatencyBudgetReasoning(slow(5), 200, rules);
    expect((await r.nextTurn(turn)).tool).toBe('llm_tool');
    expect(r.status().fallbackActive).toBeFalsy();
  });

  it('falls back to rules when a turn would overrun the budget, and stays there', async () => {
    const r = new LatencyBudgetReasoning(slow(500), 40, rules);
    const t0 = Date.now();
    expect((await r.nextTurn(turn)).tool).toBe('rules_tool');
    expect(Date.now() - t0).toBeLessThan(300);
    expect((await r.nextTurn(turn)).tool).toBe('rules_tool');
    expect(r.status()).toMatchObject({
      fallbackActive: true,
      adapter: 'llm->rules(latency budget)',
    });
  });
});

describe('buildReasoningAdapter', () => {
  it('shares one instance per configuration so the circuit breaker spans requests', () => {
    expect(buildReasoningAdapter('rules')).toBe(buildReasoningAdapter('rules'));
  });
  it('keeps the scripted fault adapter per call', () => {
    expect(buildReasoningAdapter('fault')).not.toBe(
      buildReasoningAdapter('fault'),
    );
  });
});
