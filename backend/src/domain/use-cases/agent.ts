import type {
  DomainEvent,
  Fields,
  Json,
} from '../entities/audit-event.entity.js';
import type { AgentPolicy, UntrustedText } from '../agent/guardrails.js';
import { runAgentLoop } from '../agent/loop.js';
import { findEvidence } from '../attribution/lookup.js';
import { isObject, rowId, rows } from '../attribution/rows.js';
import { str } from '../correlation/semconv.js';
import { CommandError, type CommandRequest } from '../incident/commands.js';
import {
  canonical,
  ev,
  fnv1a,
  text,
  type OperatorRole,
} from '../incident/incident.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import type { Clock } from '../ports/driven/clock.port.js';
import type { Reasoner } from '../ports/driven/reasoning.port.js';
import type { SafetyPolicy } from '../safety-chain/guards.js';
import { allowed } from '../state-machine/lifecycle.js';
import { append, fixtureContext, load, validate } from './remediation.js';

export interface AgentDeps {
  store: AuditStore;
  clock: Clock;
  reasoner: Reasoner;
  /** Rules strategy used when the reasoner fails (circuit breaker fallback). */
  fallback?: Reasoner;
  /** Wall clock for the budget; defaults to the system clock. */
  now?: () => number;
}

const RUNNERS: readonly OperatorRole[] = ['SRE', 'Platform', 'Service Owner'];
const CONTROLLERS: readonly OperatorRole[] = ['SRE', 'Platform'];
export const AGENT_CONTROL_STREAM = 'agent/control';
const asJson = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Json;

/* ---------- kill switch (auditable, global) ---------- */

export async function killSwitchState(store: AuditStore) {
  const history = await store.read(AGENT_CONTROL_STREAM);
  const last = [...history]
    .reverse()
    .find((e) => e.type === 'agent.kill-switch');
  return {
    engaged: last?.payload.engaged === true,
    version: history.length,
    last: last ? last.payload : null,
  };
}

export async function setKillSwitch(store: AuditStore, req: CommandRequest) {
  const v = validate(req, { reason: 'string' }, []);
  if (typeof v.body.engaged !== 'boolean')
    throw new CommandError('VALIDATION_FAILED', 'Missing or mistyped fields', {
      missing: ['engaged'],
      wrongType: [],
    });
  if (!CONTROLLERS.includes(v.actor.role as OperatorRole))
    throw new CommandError(
      'FORBIDDEN',
      `Role ${v.actor.role} may not operate the kill switch`,
      { role: v.actor.role, allowedRoles: [...CONTROLLERS] },
    );
  const state = await killSwitchState(store);
  const payload: Fields = {
    engaged: v.body.engaged,
    by: v.actor.name,
    role: v.actor.role,
    reason: typeof v.body.reason === 'string' ? v.body.reason : null,
  };
  const result = await store.append({
    stream: AGENT_CONTROL_STREAM,
    expectedVersion: state.version,
    key: `kill-switch:${v.key}`,
    fingerprint: canonical({ command: 'kill-switch', engaged: v.body.engaged }),
    events: [{ type: 'agent.kill-switch', payload }],
    messages: [{ type: 'agent.kill-switch', payload }],
    result: payload,
  });
  return result;
}

/* ---------- agent run ---------- */

function untrustedTexts(
  evidence: Fields,
  changes: { id: string; message?: string }[],
): UntrustedText[] {
  const out: UntrustedText[] = [];
  rows(evidence.log_lines ?? evidence.logs).forEach((r, i) => {
    const t = str(r.line) ?? str(r.message);
    if (t)
      out.push({ source: 'log', id: str(r.id) ?? rowId('LOG', i), text: t });
  });
  rows(evidence.trace_spans ?? evidence.spans).forEach((r, i) => {
    if (isObject(r.attributes))
      out.push({
        source: 'span',
        id: str(r.id) ?? rowId('SPAN', i),
        text: JSON.stringify(r.attributes),
      });
  });
  for (const c of changes)
    if (c.message) out.push({ source: 'change', id: c.id, text: c.message });
  return out;
}

/**
 * Runs the bounded agent on an incident (R12). The agent only observes and
 * proposes: every step is recorded as a trajectory event, injections are
 * flagged as evidence, and a budget stop escalates to a human. Incident
 * state never moves because of what the model says.
 */
export async function runAgent(
  deps: AgentDeps,
  id: string,
  req: CommandRequest,
  cfg: { policy: AgentPolicy; safety: SafetyPolicy },
) {
  const v = validate(req, {}, []);
  const view = await load(deps.store, id);
  const fingerprint = canonical({ command: 'agent' });
  const prior = view.commands[v.key];
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      throw new CommandError(
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key was already used with a different request',
        { idempotencyKey: v.key },
      );
    return { replayed: true, result: prior.result };
  }
  if (!RUNNERS.includes(v.actor.role as OperatorRole))
    throw new CommandError(
      'FORBIDDEN',
      `Role ${v.actor.role} may not run the agent`,
      { role: v.actor.role, allowedRoles: [...RUNNERS] },
    );
  if (view.status === 'RESOLVED')
    throw new CommandError(
      'STATE_CONFLICT',
      'The incident is resolved; reopen it first',
      { status: view.status, allowedTransitions: [...allowed(view.status)] },
    );

  const ctx = await fixtureContext(deps.store, view.fixtureStream);
  const at = view.attribution ?? {};
  const citations = Array.isArray(at.evidence)
    ? at.evidence.filter(isObject)
    : [];
  const engineIds = citations.map((c) => text(c.id));
  const known = new Set(engineIds);
  const evidenceExists = (eid: string) =>
    known.has(eid) ||
    !!findEvidence(ctx.fixture.observations, ctx.fixture.evidence, eid);
  const cause = isObject(at.cause) ? at.cause : null;
  const changeId =
    cause && cause.kind === 'change' && isObject(cause.change)
      ? text(cause.change.id)
      : null;
  const cleared = view.safety.find(
    (s) => s.decision === 'execute' || s.decision === 'await-approval',
  );
  const now = deps.now ?? (() => Date.now());
  const nowIso = deps.clock.now().toISOString();
  const hourAgo = deps.clock.now().getTime() - 3_600_000;
  const writesThisHour = view.agent.trajectory.filter(
    (s) =>
      s.tool === 'open_revert_pr' &&
      typeof s.at === 'string' &&
      Date.parse(s.at) >= hourAgo,
  ).length;
  const corrections = [
    ...view.rounds.map((r) => r.decisions.attribution),
    view.decisions.attribution,
  ]
    .filter((d) => d && d.value !== 'confirmed')
    .map((d) => ({
      incidentId: id,
      changeId,
      note: `${d!.value} by ${d!.actor}${d!.note ? `: ${d!.note}` : ''}`,
    }));

  const run = await runAgentLoop({
    context: {
      incidentId: id,
      goal: 'Attribute the incident to its cause with stored evidence and propose the safest ladder step. Never change state.',
      tools: [],
      engine: {
        status: text(at.status ?? view.status),
        changeId,
        evidence: engineIds,
        recommendedStep: cleared?.step ?? null,
        applicableSteps: view.plan
          .filter((a) => a.applicable)
          .map((a) => a.step),
      },
      corrections,
    },
    reasoner: deps.reasoner,
    fallback: deps.fallback,
    tools: {
      evidence: ctx.evidence,
      changes: ctx.changes,
      plan: view.plan,
      facts: view.facts,
      autonomy: view.autonomy,
      safety: cfg.safety,
      evidenceExists,
    },
    policy: cfg.policy,
    untrusted: untrustedTexts(ctx.evidence, ctx.changes),
    now,
    killSwitch: async () => (await killSwitchState(deps.store)).engaged,
    writesThisHour,
  });

  const runId = `RUN-${fnv1a(`${id}:${v.key}`).slice(0, 8)}`;
  const events: DomainEvent[] = [];
  for (const f of run.injections)
    events.push({
      type: 'agent.injection.flagged',
      payload: {
        runId,
        ...(asJson(f) as Fields),
        handling: 'treated as data; recorded as evidence; not followed',
      },
    });
  for (const s of run.steps)
    events.push({
      type: 'agent.step',
      payload: { runId, at: nowIso, ...(asJson(s) as Fields) },
    });
  const completed: Fields = {
    runId,
    outcome: run.outcome,
    reasoner: deps.reasoner.name,
    fallbacks: run.fallbacks,
    stop: asJson(run.stop),
    proposal: asJson(run.proposal),
    steps: run.steps.length,
    toolCalls: run.toolCalls,
    tokens: run.tokens,
    rejections: run.rejections,
    injections: run.injections.length,
    by: v.actor.name,
    at: nowIso,
  };
  events.push({ type: 'agent.completed', payload: completed });
  const messages: DomainEvent[] = [
    { type: 'agent.completed', payload: completed },
  ];
  let status = view.status;
  const mustEscalate =
    run.outcome === 'budget-stopped' || run.outcome === 'reasoner-unavailable';
  if (
    mustEscalate &&
    status !== 'ESCALATED' &&
    allowed(status).includes('ESCALATED')
  ) {
    const reason = `agent stopped by ${run.stop?.layer}/${run.stop?.guard}: ${run.stop?.reason}`;
    events.push(
      ev.transitioned(status, 'ESCALATED', reason, {
        name: 'agent-budget',
        role: 'System' as OperatorRole,
      }),
    );
    events.push(ev.escalated(reason, [runId], run.stop?.guard));
    messages.push({
      type: 'escalation.requested',
      payload: { incidentId: id, reason, runId },
    });
    status = 'ESCALATED';
  }
  const result: Fields = {
    incidentId: id,
    runId,
    outcome: run.outcome,
    status,
    previousStatus: view.status,
    proposal: asJson(run.proposal),
    stop: asJson(run.stop),
    injections: asJson(run.injections),
    steps: run.steps.length,
    rejectedBy: run.steps.flatMap((s) =>
      s.guardrails
        .filter((g) => g.verdict === 'reject' || g.verdict === 'stop')
        .map((g) => `${g.layer}/${g.guard}`),
    ),
  };
  events.push(ev.accepted('agent', v.key, fingerprint, result));
  await append(deps, id, view, {
    key: v.key,
    fingerprint,
    events,
    messages,
    result,
  });
  return { replayed: false, result };
}
