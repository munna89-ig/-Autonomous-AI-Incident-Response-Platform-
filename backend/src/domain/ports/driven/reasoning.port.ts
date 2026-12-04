import type { Evidence } from '../../entities/observation.entity.js';
export interface Reasoning {
  propose(
    evidence: readonly Evidence[],
  ): Promise<{ summary: string; evidenceIds: string[] }>;
}

/* ---------- Phase 7: bounded agent reasoning ---------- */

export interface ToolSpecView {
  name: string;
  kind: 'read' | 'propose' | 'write';
  args: Record<string, string>;
  description: string;
}

/** What the model sees. Untrusted text is always wrapped as data. */
export interface ReasonerContext {
  incidentId: string;
  goal: string;
  step: number;
  tools: ToolSpecView[];
  observations: { step: number; tool: string; result: unknown }[];
  /** Deterministic engine output, for the rules strategy and as a reference. */
  engine: {
    status: string;
    changeId: string | null;
    evidence: string[];
    recommendedStep: number | null;
    applicableSteps: number[];
  };
  corrections: { incidentId: string; changeId: string | null; note: string }[];
  lastRejection: string | null;
}

export interface ModelTurn {
  /** Raw model text: parsed and validated only by the output guardrail. */
  raw: string;
  tokens: { input: number; output: number };
  model: string;
}

export interface Reasoner {
  readonly name: string;
  next(ctx: ReasonerContext): Promise<ModelTurn>;
}
