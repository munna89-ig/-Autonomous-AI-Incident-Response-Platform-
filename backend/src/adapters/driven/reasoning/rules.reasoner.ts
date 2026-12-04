import type {
  ModelTurn,
  Reasoner,
  ReasonerContext,
} from '../../../domain/ports/driven/reasoning.port.js';

/**
 * Deterministic strategy: observe the changes and metrics with allowlisted
 * tools, then propose exactly what the deterministic engine found. Never
 * invents evidence; the fallback when the LLM is unavailable.
 */
export class RulesReasoner implements Reasoner {
  readonly name = 'rules';
  next(ctx: ReasonerContext): Promise<ModelTurn> {
    const done = new Set(ctx.observations.map((o) => o.tool));
    const turn = (v: unknown): ModelTurn => ({
      raw: JSON.stringify(v),
      tokens: { input: 0, output: 0 },
      model: 'rules',
    });
    if (!done.has('list_changes'))
      return Promise.resolve(
        turn({
          summary: 'observe: list recent changes',
          action: { tool: 'list_changes', args: {} },
        }),
      );
    if (!done.has('query_metrics'))
      return Promise.resolve(
        turn({
          summary: 'observe: error metrics in the window',
          action: { tool: 'query_metrics', args: { limit: 10 } },
        }),
      );
    const e = ctx.engine;
    const planRejected = /plan|safety-chain/.test(ctx.lastRejection ?? '');
    const final: Record<string, unknown> = {};
    if (e.evidence.length)
      final.attribution = { changeId: e.changeId, evidence: e.evidence };
    if (e.recommendedStep !== null && !planRejected)
      final.plan = { step: e.recommendedStep };
    return Promise.resolve(
      turn({
        summary: e.evidence.length
          ? `engine attribution ${e.changeId ?? 'non-change cause'} with ${e.evidence.length} citations`
          : `engine status ${e.status}: no attribution to propose`,
        final,
      }),
    );
  }
}
