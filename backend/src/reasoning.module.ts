import { Module } from '@nestjs/common';
import { TOKENS } from './domain/ports/tokens.js';
import type { Reasoning } from './domain/ports/driven/reasoning.port.js';
import { agentConfig } from './config/config.loader.js';
import { DeterministicRulesReasoningAdapter } from './adapters/driven/reasoning/deterministic-rules.adapter.js';
import { FaultReasoningAdapter } from './adapters/driven/reasoning/fault.adapter.js';
import { LlmCircuitBreakerReasoningAdapter } from './adapters/driven/reasoning/llm-circuit-breaker.adapter.js';

/**
 * Resolves the active Reasoning adapter strictly from configuration
 * (adapters.config.yaml `reasoning` or `REASONING_ADAPTER` env var).
 * Swapping between `rules`, `llm` (with Circuit Breaker + Rules fallback),
 * and `fault` requires zero code changes.
 */
/**
 * One shared instance per configuration, so the LLM circuit breaker and its
 * concurrency cap apply across all requests. (A new instance per request reset
 * the breaker every time and let bursts hit the model unbounded.) The fault
 * adapter replays a scripted sequence, so it stays per call.
 */
const shared = new Map<string, Reasoning>();

export function buildReasoningAdapter(
  override?: 'rules' | 'llm' | 'fault',
): Reasoning {
  const cfg = agentConfig();
  const mode = override ?? cfg.reasoning;
  if (mode === 'fault') {
    return new FaultReasoningAdapter(cfg.faultFixture);
  }
  const key = JSON.stringify([
    mode,
    mode === 'llm'
      ? [
          cfg.llmApiKey,
          cfg.llmModel,
          cfg.llmTimeoutMs,
          cfg.llmBreakerFailures,
          cfg.llmBreakerCooldownMs,
          cfg.llmMaxConcurrent,
          cfg.llmRetryBudget,
        ]
      : null,
  ]);
  const existing = shared.get(key);
  if (existing) return existing;
  const created = createReasoningAdapter(mode, cfg);
  shared.set(key, created);
  return created;
}

function createReasoningAdapter(
  mode: string,
  cfg: ReturnType<typeof agentConfig>,
): Reasoning {
  if (mode === 'llm') {
    return new LlmCircuitBreakerReasoningAdapter({
      apiKey: cfg.llmApiKey,
      model: cfg.llmModel,
      timeoutMs: cfg.llmTimeoutMs,
      failureThreshold: cfg.llmBreakerFailures,
      cooldownMs: cfg.llmBreakerCooldownMs,
      maxConcurrent: cfg.llmMaxConcurrent,
      retryBudget: cfg.llmRetryBudget,
    });
  }
  return new DeterministicRulesReasoningAdapter();
}

@Module({
  providers: [
    {
      provide: TOKENS.reasoning,
      useFactory: () => buildReasoningAdapter(),
    },
  ],
  exports: [TOKENS.reasoning],
})
export class ReasoningModule {}
