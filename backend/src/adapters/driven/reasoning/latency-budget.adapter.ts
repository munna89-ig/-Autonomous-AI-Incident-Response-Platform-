import type { Evidence } from '../../../domain/entities/observation.entity.js';
import type {
  AgentProposal,
  Reasoning,
  ReasoningAdapterStatus,
  ReasoningTurnInput,
} from '../../../domain/ports/driven/reasoning.port.js';
import { DeterministicRulesReasoningAdapter } from './deterministic-rules.adapter.js';

/**
 * Caps how long one agent run may wait on a remote model in total.
 *
 * Used where the caller is waiting synchronously (opening an incident): once
 * the budget is spent, or a single turn would overrun it, the remaining turns
 * are answered by the deterministic rules engine. Create one per run.
 */
export class LatencyBudgetReasoning implements Reasoning {
  readonly name: string;
  private spentMs = 0;
  private degraded = false;

  constructor(
    private readonly inner: Reasoning,
    private readonly budgetMs: number,
    private readonly fallback: Reasoning = new DeterministicRulesReasoningAdapter(),
    private readonly now: () => number = () => Date.now(),
  ) {
    this.name = inner.name ?? 'reasoning';
  }

  status(): ReasoningAdapterStatus {
    const base = this.inner.status?.() ?? { adapter: this.name };
    return this.degraded
      ? {
          ...base,
          adapter: `${this.name}->rules(latency budget)`,
          fallbackActive: true,
        }
      : base;
  }

  private async withBudget<T>(
    call: () => Promise<T>,
    fallback: () => Promise<T>,
  ): Promise<T> {
    const remaining = this.budgetMs - this.spentMs;
    if (remaining <= 0) {
      this.degraded = true;
      return fallback();
    }
    const t0 = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), remaining);
    });
    try {
      const out = await Promise.race([call(), timeout]);
      if (out === 'timeout') {
        this.degraded = true;
        return fallback();
      }
      return out;
    } finally {
      if (timer) clearTimeout(timer);
      this.spentMs += this.now() - t0;
    }
  }

  propose(evidence: readonly Evidence[]) {
    return this.withBudget(
      () => this.inner.propose(evidence),
      () => this.fallback.propose(evidence),
    );
  }

  nextTurn(input: ReasoningTurnInput): Promise<AgentProposal> {
    const inner = this.inner.nextTurn?.bind(this.inner);
    const fb = this.fallback.nextTurn?.bind(this.fallback);
    if (!fb) return Promise.reject(new Error('Fallback must support nextTurn'));
    if (!inner) return fb(input);
    return this.withBudget(
      () => inner(input),
      () => fb(input),
    );
  }
}
