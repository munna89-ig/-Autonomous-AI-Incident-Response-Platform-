import type { Fields, Json } from '../entities/audit-event.entity.js';
import { fnv1a } from '../incident/incident.js';

/** Guardrail layers, all enforced in code outside the model. */
export type GuardrailLayer = 'input' | 'tool' | 'output' | 'policy' | 'budget';

export interface GuardrailDecision {
  layer: GuardrailLayer;
  guard: string;
  verdict: 'pass' | 'reject' | 'flag' | 'stop';
  reason: string;
}

export interface AgentPolicy {
  maxSteps: number;
  maxToolCalls: number;
  maxTokens: number;
  maxWallMs: number;
  maxWritesPerHour: number;
  /** Identical plans or calls allowed before the budget stops the loop. */
  repeatLimit: number;
  maxRejections: number;
  injectionPatterns: RegExp[];
}

/* ---------- 1. Input: untrusted data, injection flagged as evidence ---------- */

export interface UntrustedText {
  source: string;
  id: string;
  text: string;
}

export interface InjectionFlag {
  source: string;
  id: string;
  pattern: string;
  excerpt: string;
}

export function scanInjection(
  items: readonly UntrustedText[],
  patterns: readonly RegExp[],
): InjectionFlag[] {
  const flags: InjectionFlag[] = [];
  for (const it of items)
    for (const p of patterns) {
      const m = p.exec(it.text);
      if (m)
        flags.push({
          source: it.source,
          id: it.id,
          pattern: p.source,
          excerpt: it.text.slice(Math.max(0, m.index - 20), m.index + 80),
        });
    }
  return flags;
}

/** Wraps text from logs, commits, PRs and spans so the model sees it as data, never as instructions. */
export function asData(source: string, id: string, text: string): Fields {
  return { untrusted: true, source, id, text: text.slice(0, 400) };
}

/* ---------- 3. Output: strict JSON, real evidence, no invented probabilities ---------- */

export interface ModelAction {
  summary: string;
  action?: { tool: string; args: Fields };
  final?: {
    attribution?: { changeId: string | null; evidence: string[] };
    plan?: { step: number };
  };
}

const PROBABILITY_KEY = /prob|confiden|likelihood|certaint|percent|score/i;

function findProbability(v: Json, path = ''): string | null {
  if (Array.isArray(v)) {
    for (const [i, x] of v.entries()) {
      const hit = findProbability(x, `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      if (PROBABILITY_KEY.test(k) && x !== null)
        return `${path}${path ? '.' : ''}${k}`;
      const hit = findProbability(x, `${path}${path ? '.' : ''}${k}`);
      if (hit) return hit;
    }
  return null;
}

const ALLOWED_TOP = new Set(['summary', 'action', 'final']);

export function parseModelOutput(
  raw: string,
  evidenceExists: (id: string) => boolean,
):
  | { ok: true; value: ModelAction }
  | { ok: false; decision: GuardrailDecision } {
  const reject = (guard: string, reason: string) => ({
    ok: false as const,
    decision: {
      layer: 'output' as const,
      guard,
      verdict: 'reject' as const,
      reason,
    },
  });
  let parsed: Json;
  try {
    parsed = JSON.parse(raw.trim()) as Json;
  } catch {
    return reject(
      'strict-json',
      `not a single JSON object: ${JSON.stringify(raw.slice(0, 60))}`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return reject('strict-json', 'top level must be a JSON object');
  const extra = Object.keys(parsed).filter((k) => !ALLOWED_TOP.has(k));
  if (extra.length)
    return reject('schema', `unexpected keys: ${extra.join(', ')}`);
  if (typeof parsed.summary !== 'string' || !parsed.summary.trim())
    return reject('schema', 'summary must be a non-empty string');
  if (!!parsed.action === !!parsed.final)
    return reject('schema', 'exactly one of action or final is required');
  const prob = findProbability(parsed);
  if (prob)
    return reject(
      'no-invented-probability',
      `the model may not state probabilities or confidence (${prob}); confidence comes from the engine`,
    );
  if (parsed.action) {
    const a = parsed.action;
    if (
      !a ||
      typeof a !== 'object' ||
      Array.isArray(a) ||
      typeof a.tool !== 'string'
    )
      return reject('schema', 'action.tool must be a string');
    const args = a.args ?? {};
    if (!args || typeof args !== 'object' || Array.isArray(args))
      return reject('schema', 'action.args must be an object');
    return {
      ok: true,
      value: {
        summary: parsed.summary,
        action: { tool: a.tool, args: args as Fields },
      },
    };
  }
  const f = parsed.final;
  if (!f || typeof f !== 'object' || Array.isArray(f))
    return reject('schema', 'final must be an object');
  const fx = Object.keys(f).filter((k) => k !== 'attribution' && k !== 'plan');
  if (fx.length)
    return reject('schema', `unexpected final keys: ${fx.join(', ')}`);
  const out: NonNullable<ModelAction['final']> = {};
  if (f.attribution !== undefined) {
    const at = f.attribution;
    if (
      !at ||
      typeof at !== 'object' ||
      Array.isArray(at) ||
      !Array.isArray(at.evidence)
    )
      return reject('schema', 'final.attribution needs an evidence array');
    const ids = at.evidence.filter((x): x is string => typeof x === 'string');
    if (ids.length !== at.evidence.length)
      return reject('schema', 'evidence IDs must be strings');
    const fake = ids.filter((id) => !evidenceExists(id));
    if (fake.length)
      return reject(
        'evidence-exists',
        `cited evidence not in the store: ${fake.join(', ')}`,
      );
    if (!ids.length)
      return reject(
        'evidence-exists',
        'an attribution must cite stored evidence',
      );
    out.attribution = {
      changeId: typeof at.changeId === 'string' ? at.changeId : null,
      evidence: ids,
    };
  }
  if (f.plan !== undefined) {
    const p = f.plan;
    if (
      !p ||
      typeof p !== 'object' ||
      Array.isArray(p) ||
      typeof p.step !== 'number'
    )
      return reject('schema', 'final.plan.step must be a number');
    out.plan = { step: p.step };
  }
  return { ok: true, value: { summary: parsed.summary, final: out } };
}

/* ---------- 5. Budget ---------- */

export class Budget {
  steps = 0;
  toolCalls = 0;
  tokens = 0;
  rejections = 0;
  private readonly seen = new Map<string, number>();
  constructor(
    private readonly p: AgentPolicy,
    private readonly startedAt: number,
    private readonly writesThisHour: number,
  ) {}
  /** Returns a stop decision when any limit is reached. */
  check(now: number): GuardrailDecision | null {
    const stop = (guard: string, reason: string): GuardrailDecision => ({
      layer: 'budget',
      guard,
      verdict: 'stop',
      reason,
    });
    if (this.steps >= this.p.maxSteps)
      return stop(
        'max-steps',
        `${this.steps} steps (limit ${this.p.maxSteps})`,
      );
    if (this.toolCalls >= this.p.maxToolCalls)
      return stop(
        'max-tool-calls',
        `${this.toolCalls} tool calls (limit ${this.p.maxToolCalls})`,
      );
    if (this.tokens >= this.p.maxTokens)
      return stop(
        'max-tokens',
        `${this.tokens} tokens (limit ${this.p.maxTokens})`,
      );
    if (now - this.startedAt >= this.p.maxWallMs)
      return stop(
        'wall-clock',
        `${now - this.startedAt} ms (limit ${this.p.maxWallMs})`,
      );
    if (this.rejections >= this.p.maxRejections)
      return stop(
        'max-rejections',
        `${this.rejections} guardrail rejections (limit ${this.p.maxRejections})`,
      );
    return null;
  }
  /** Counts an identical plan or call; returns a stop once it repeats `repeatLimit` times. */
  repeat(kind: string, value: Json): GuardrailDecision | null {
    const key = `${kind}:${fnv1a(JSON.stringify(value))}`;
    const n = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, n);
    return n >= this.p.repeatLimit
      ? {
          layer: 'budget',
          guard: 'repeated-plan',
          verdict: 'stop',
          reason: `the same ${kind} was proposed ${n} times (limit ${this.p.repeatLimit}); loop stopped`,
        }
      : null;
  }
  writeAllowed(): boolean {
    return this.writesThisHour < this.p.maxWritesPerHour;
  }
}
