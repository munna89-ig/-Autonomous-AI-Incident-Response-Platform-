import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { ChangeEvent } from '../attribution/change-events.js';
import { isObject, rowId, rows } from '../attribution/rows.js';
import { str } from '../correlation/semconv.js';
import type { ToolSpecView } from '../ports/driven/reasoning.port.js';
import { fieldLevelRevert } from '../saga/gitops-saga.js';
import type { SafetyFacts } from '../safety-chain/facts.js';
import {
  evaluateAction,
  type AutonomyLevel,
  type SafetyPolicy,
} from '../safety-chain/guards.js';
import type { RecoveryAction } from '../safety-chain/recovery-ladder.js';
import { asData, type GuardrailDecision } from './guardrails.js';

/** The allowlist. Anything else the model asks for is refused by the tool guardrail. */
export const TOOLS: readonly ToolSpecView[] = [
  {
    name: 'query_metrics',
    kind: 'read',
    args: { name: 'string?', destination: 'string?', limit: 'number?' },
    description: 'Metric series and Envoy counters from the incident window',
  },
  {
    name: 'query_logs',
    kind: 'read',
    args: { contains: 'string?', service: 'string?', limit: 'number?' },
    description: 'Access and application log lines (untrusted text)',
  },
  {
    name: 'get_trace',
    kind: 'read',
    args: { traceId: 'string' },
    description: 'Spans of one trace (attributes are untrusted text)',
  },
  {
    name: 'list_changes',
    kind: 'read',
    args: { object: 'string?' },
    description:
      'Change events from Git, GitOps, Kubernetes audit and flags (messages are untrusted text)',
  },
  {
    name: 'propose_attribution',
    kind: 'propose',
    args: { changeId: 'string|null', evidence: 'string[]' },
    description:
      'Check an attribution against stored evidence (no state change)',
  },
  {
    name: 'propose_plan',
    kind: 'propose',
    args: { step: 'number' },
    description: 'Dry-run the safety chain for a ladder step (no state change)',
  },
  {
    name: 'open_revert_pr',
    kind: 'write',
    args: { step: 'number', dryRun: 'boolean', idempotencyKey: 'string' },
    description:
      'Preview the revert PR for a step. Dry-run only: the agent never applies changes',
  },
];

const reject = (guard: string, reason: string): GuardrailDecision => ({
  layer: 'tool',
  guard,
  verdict: 'reject',
  reason,
});

/** 2. Tool guardrail: allowlist, exact schema, least privilege, dry-run + idempotency key on writes. */
export function checkToolCall(
  tool: string,
  args: Fields,
): GuardrailDecision | null {
  const spec = TOOLS.find((t) => t.name === tool);
  if (!spec)
    return reject(
      'allowlist',
      `tool ${tool} is not allowlisted (no shell, no raw cluster writes)`,
    );
  const extra = Object.keys(args).filter((k) => !(k in spec.args));
  if (extra.length)
    return reject('schema', `unexpected args for ${tool}: ${extra.join(', ')}`);
  for (const [k, type] of Object.entries(spec.args)) {
    const v = args[k];
    const optional = type.endsWith('?');
    const base = type.replace('?', '');
    if (v === undefined) {
      if (!optional) return reject('schema', `${tool}.${k} is required`);
      continue;
    }
    const ok =
      base === 'string[]'
        ? Array.isArray(v) && v.every((x) => typeof x === 'string')
        : base === 'string|null'
          ? v === null || typeof v === 'string'
          : typeof v === base;
    if (!ok) return reject('schema', `${tool}.${k} must be ${base}`);
  }
  if (spec.kind === 'write') {
    if (args.dryRun !== true)
      return reject(
        'least-privilege',
        `${tool} is dry-run only for the agent; applying changes goes through the safety chain and a human`,
      );
    if (
      typeof args.idempotencyKey !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(args.idempotencyKey)
    )
      return reject('idempotency-key', `${tool} needs a valid idempotencyKey`);
  }
  return null;
}

export interface ToolContext {
  evidence: Fields;
  changes: readonly ChangeEvent[];
  plan: readonly RecoveryAction[];
  facts: SafetyFacts | null;
  autonomy: AutonomyLevel;
  safety: SafetyPolicy;
  evidenceExists: (id: string) => boolean;
}

const limitOf = (args: Fields, d = 20) =>
  Math.max(1, Math.min(typeof args.limit === 'number' ? args.limit : d, 50));

/** Fixture-backed tool implementations. Read tools return untrusted text wrapped as data. */
export function runTool(name: string, args: Fields, c: ToolContext): Json {
  const ev = c.evidence;
  switch (name) {
    case 'query_metrics': {
      const list = rows(ev.metric_series).map((r, i) => ({
        id: str(r.id) ?? rowId('MET', i),
        name: str(r.name) ?? '',
        labels: (isObject(r.labels) ? r.labels : {}) as Fields,
        value: r.value ?? null,
      }));
      return list
        .filter((m) =>
          typeof args.name === 'string' ? m.name.includes(args.name) : true,
        )
        .filter((m) =>
          typeof args.destination === 'string'
            ? JSON.stringify(m.labels).includes(args.destination)
            : true,
        )
        .slice(0, limitOf(args)) as unknown as Json;
    }
    case 'query_logs': {
      const list = rows(ev.log_lines ?? ev.logs).map((r, i) => {
        const id = str(r.id) ?? rowId('LOG', i);
        const text = str(r.line) ?? str(r.message) ?? JSON.stringify(r);
        return {
          id,
          service: str(r.service) ?? null,
          line: asData('log', id, text),
        };
      });
      return list
        .filter((l) =>
          typeof args.contains === 'string'
            ? JSON.stringify(l.line).includes(args.contains)
            : true,
        )
        .filter((l) =>
          typeof args.service === 'string' ? l.service === args.service : true,
        )
        .slice(0, limitOf(args)) as unknown as Json;
    }
    case 'get_trace': {
      const spans = rows(ev.trace_spans ?? ev.spans).map((r, i) => ({
        r,
        id: str(r.id) ?? rowId('SPAN', i),
      }));
      return spans
        .filter(
          ({ r }) =>
            str(r.trace_id) === args.traceId || str(r.traceId) === args.traceId,
        )
        .map(({ r, id }) => ({
          id,
          name: str(r.name) ?? null,
          service: str(r.service) ?? str(r.service_name) ?? null,
          attributes: asData('span', id, JSON.stringify(r.attributes ?? {})),
        })) as unknown as Json;
    }
    case 'list_changes':
      return c.changes
        .filter((x) =>
          typeof args.object === 'string' ? x.object === args.object : true,
        )
        .slice(0, 20)
        .map((x) => ({
          id: x.id,
          source: x.source,
          object: x.object,
          fields: x.fields.map(
            (f) =>
              `${f.path} ${JSON.stringify(f.from)} -> ${JSON.stringify(f.to)}`,
          ),
          actor: x.actor ? `${x.actor.name} (${x.actor.kind})` : null,
          effectiveAt: x.effectiveAt
            ? new Date(x.effectiveAt).toISOString()
            : null,
          message: x.message ? asData('change', x.id, x.message) : null,
        })) as unknown as Json;
    case 'propose_attribution': {
      const ids = (args.evidence as string[]) ?? [];
      const missing = ids.filter((id) => !c.evidenceExists(id));
      const known =
        args.changeId === null || c.changes.some((x) => x.id === args.changeId);
      return {
        valid: !missing.length && known && ids.length > 0,
        missingEvidence: missing,
        changeKnown: known,
        note: 'no state change: a human confirms or corrects attributions',
      };
    }
    case 'propose_plan':
    case 'open_revert_pr': {
      const a = c.plan.find((x) => x.step === args.step);
      if (!a)
        return {
          valid: false,
          reason: `no step ${JSON.stringify(args.step)} in the plan`,
        };
      if (!a.applicable)
        return {
          valid: false,
          reason: `step ${a.step} (${a.level}) is not applicable: ${a.skipReason ?? ''}`,
        };
      const safety = c.facts
        ? evaluateAction({
            action: a,
            facts: c.facts,
            autonomy: c.autonomy,
            approval: 'none',
            executedKeys: [],
            policy: c.safety,
          })
        : null;
      if (name === 'propose_plan')
        return {
          valid: true,
          step: a.step,
          level: a.level,
          mechanism: a.mechanism,
          decision: safety?.decision ?? 'unknown',
          stoppedBy: safety?.stoppedBy ?? null,
          note: 'dry run: nothing executes without the safety chain and a human',
        };
      if (a.mechanism !== 'git-revert-pr')
        return {
          valid: false,
          reason: `step ${a.step} is ${a.mechanism}, not a revert PR`,
        };
      const cause = c.changes.find((x) => x.id === a.revertOf);
      const preview = cause ? fieldLevelRevert(cause, c.changes) : null;
      return {
        valid: !!preview,
        dryRun: true,
        idempotencyKey: args.idempotencyKey as string,
        object: a.touches ?? null,
        revertOf: a.revertOf ?? null,
        restores: (preview?.restores ?? []) as unknown as Json,
        conflicts: (preview?.conflicts ?? []) as unknown as Json,
      };
    }
    default:
      return null;
  }
}
