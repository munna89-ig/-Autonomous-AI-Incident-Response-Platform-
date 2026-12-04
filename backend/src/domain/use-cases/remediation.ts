import type {
  DomainEvent,
  Fields,
  Json,
} from '../entities/audit-event.entity.js';
import {
  normalizeChanges,
  rawChangeRows,
  type ChangeEvent,
} from '../attribution/change-events.js';
import { isObject } from '../attribution/rows.js';
import {
  CommandError,
  decideOutcome,
  validateRequest,
  type CommandRequest,
} from '../incident/commands.js';
import {
  canonical,
  ev,
  incidentStream,
  OPERATOR_ROLES,
  project,
  text,
  type Actor,
  type IncidentView,
  type OperatorRole,
} from '../incident/incident.js';
import {
  assessRecovery,
  budgetConsumed,
  type VerificationPolicy,
} from '../incident/verify.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import type { Clock } from '../ports/driven/clock.port.js';
import type { RemediationGateway } from '../ports/driven/remediation.port.js';
import { rollbackEffect, runSaga } from '../saga/gitops-saga.js';
import type { SafetyPolicy } from '../safety-chain/guards.js';
import type { RecoveryAction } from '../safety-chain/recovery-ladder.js';
import { evaluateSlo } from '../slo/evaluate.js';
import type { SloPolicy } from '../slo/policy.js';
import type { IncidentStatus } from '../state-machine/incident-status.enum.js';
import { allowed } from '../state-machine/lifecycle.js';
import { loadStoredFixture, StreamNotFoundError } from './slo-evaluation.js';

export interface RemediationDeps {
  store: AuditStore;
  clock: Clock;
  gateway: RemediationGateway;
}

const EXECUTORS: readonly OperatorRole[] = ['SRE', 'Platform'];
const VERIFIERS: readonly OperatorRole[] = ['SRE', 'Platform', 'Service Owner'];
const ID = /^INC-[0-9a-f]{12}$/;
const asJson = <T>(v: T) => JSON.parse(JSON.stringify(v ?? null)) as Json;

function validate(
  req: CommandRequest,
  fields: Record<string, 'string' | 'number'>,
  required: string[],
) {
  const missing: string[] = [];
  const wrongType: string[] = [];
  if (typeof req.idempotencyKey !== 'string' || !req.idempotencyKey)
    missing.push('Idempotency-Key');
  if (typeof req.role !== 'string' || !req.role)
    missing.push('X-Operator-Role');
  const body: Fields =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Fields)
      : {};
  for (const [name, type] of Object.entries(fields)) {
    const v = body[name];
    if (v === undefined || v === null) {
      if (required.includes(name)) missing.push(name);
    } else if (typeof v !== type) wrongType.push(name);
  }
  if (missing.length || wrongType.length)
    throw new CommandError('VALIDATION_FAILED', 'Missing or mistyped fields', {
      missing,
      wrongType,
    });
  const invalid: Fields = {};
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(req.idempotencyKey as string))
    invalid['Idempotency-Key'] = { got: req.idempotencyKey as string };
  if (!OPERATOR_ROLES.includes(req.role as OperatorRole))
    invalid['X-Operator-Role'] = {
      got: req.role as string,
      allowed: [...OPERATOR_ROLES],
    };
  if (Object.keys(invalid).length)
    throw new CommandError(
      'UNPROCESSABLE',
      'Field values are not allowed',
      invalid,
    );
  const actor: Actor = {
    name:
      typeof req.actor === 'string' && req.actor.trim()
        ? req.actor.trim().slice(0, 64)
        : 'anonymous',
    role: req.role as OperatorRole,
    ...(typeof req.actorUserId === 'string' && req.actorUserId.trim()
      ? { userId: req.actorUserId.trim().slice(0, 128) }
      : {}),
    ...(typeof req.teamId === 'string' && req.teamId.trim()
      ? { teamId: req.teamId.trim().slice(0, 64) }
      : {}),
  };
  return { key: req.idempotencyKey as string, body, actor };
}

async function load(store: AuditStore, id: string) {
  const view = ID.test(id)
    ? project(id, await store.read(incidentStream(id)))
    : undefined;
  if (!view)
    throw new CommandError('NOT_FOUND', `Incident ${id} not found`, {
      incidentId: id,
    });
  return view;
}

async function fixtureContext(store: AuditStore, stream: string) {
  const fixture = await loadStoredFixture(store, stream);
  const evidence = isObject(fixture.evidence) ? fixture.evidence : {};
  return {
    fixture,
    evidence,
    changes: normalizeChanges(rawChangeRows(evidence)).changes,
    simulation: (isObject(evidence.remediation_sim)
      ? evidence.remediation_sim
      : {}) as Fields,
  };
}

function append(
  deps: { store: AuditStore },
  id: string,
  view: IncidentView,
  o: {
    key: string;
    fingerprint: string;
    events: DomainEvent[];
    messages: DomainEvent[];
    result: Fields;
  },
) {
  return deps.store
    .append({
      stream: incidentStream(id),
      expectedVersion: view.version,
      ...o,
    })
    .catch((err: unknown) => {
      if (err instanceof Error && /version conflict/i.test(err.message))
        throw new CommandError(
          'STATE_CONFLICT',
          'The incident changed concurrently; re-read and retry',
          { incidentId: id },
        );
      if (err instanceof Error && /Idempotency key reused/i.test(err.message))
        throw new CommandError(
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key was already used with a different request',
          { idempotencyKey: o.key },
        );
      throw err;
    });
}

function evidenceIds(view: IncidentView): string[] {
  const list = view.attribution?.evidence;
  return Array.isArray(list)
    ? list.flatMap((e) =>
        isObject(e) && typeof e.id === 'string'
          ? [`${text(e.kind)}:${e.id}`]
          : [],
      )
    : [];
}

/**
 * Executes the dispatched action (R5/R11). Replaying an action whose
 * idempotency key already has an effect returns the original outcome and
 * records `action.replayed`: one effect, two audit records.
 */
export async function executeAction(
  deps: RemediationDeps,
  id: string,
  req: CommandRequest,
) {
  const v = validate(req, { step: 'number' }, []);
  const view = await load(deps.store, id);
  const step = typeof v.body.step === 'number' ? v.body.step : undefined;
  const action: RecoveryAction | undefined =
    step !== undefined
      ? view.plan.find((a) => a.step === step)
      : [...view.plan]
          .reverse()
          .find((a) => view.dispatched.includes(a.idempotencyKey));
  if (step !== undefined && !action)
    throw new CommandError('UNPROCESSABLE', `No step ${step} in the plan`, {
      step,
      steps: view.plan.map((a) => a.step),
    });
  const fingerprint = canonical({
    command: 'execute',
    body: { key: action?.idempotencyKey ?? null },
  });

  // (3) idempotency: an applied action is never applied again.
  const prior = action ? view.applied[action.idempotencyKey] : undefined;
  if (action && prior) {
    const result: Fields = { ...prior.result, replayed: true };
    const receipt = `${v.key}:replay:${view.version}`;
    await append(deps, id, view, {
      key: receipt,
      fingerprint: canonical({ command: 'execute-replay', key: receipt }),
      events: [
        {
          type: 'action.replayed',
          payload: {
            idempotencyKey: action.idempotencyKey,
            requestKey: v.key,
            by: v.actor.name,
            ...(v.actor.userId ? { actorUserId: v.actor.userId } : {}),
            role: v.actor.role,
            originalOutcome: prior.outcome,
          },
        },
      ],
      messages: [],
      result,
    });
    return { replayed: true, result };
  }

  // (4) authorization, (5) state.
  if (!EXECUTORS.includes(v.actor.role as OperatorRole))
    throw new CommandError(
      'FORBIDDEN',
      `Role ${v.actor.role} may not execute actions`,
      {
        role: v.actor.role,
        allowedRoles: [...EXECUTORS],
      },
    );
  if (
    view.status !== 'EXECUTING' ||
    !action ||
    !view.dispatched.includes(action.idempotencyKey)
  )
    throw new CommandError(
      'STATE_CONFLICT',
      action && view.status === 'EXECUTING'
        ? `Step ${action.step} was not cleared by the safety chain`
        : `Cannot execute while the incident is ${view.status}`,
      {
        status: view.status,
        requiredStatus: ['EXECUTING'],
        dispatched: view.dispatched,
        allowedTransitions: [...allowed(view.status)],
      },
    );

  const ctx = await fixtureContext(deps.store, view.fixtureStream);
  const cause = ctx.changes.find((c) => c.id === action.revertOf);
  const app = view.facts?.apps.find((a) =>
    action.touches ? a.objects.includes(action.touches) : false,
  );
  const saga = await runSaga(
    {
      incidentId: id,
      action,
      cause,
      changes: ctx.changes,
      app,
      approvedBy: view.decisions.plan
        ? `${view.decisions.plan.actor} (${view.decisions.plan.role})`
        : null,
      evidence: evidenceIds(view),
      at: view.incidentClock + 60_000,
      previousRevision: cause ? (cause.revision ?? cause.id) : null,
      simulation: ctx.simulation,
    },
    deps.gateway,
  );
  const events: DomainEvent[] = [...saga.events];
  const messages: DomainEvent[] = [];
  let status: IncidentStatus = view.status;
  const move = (to: IncidentStatus, reason: string) => {
    events.push(ev.transitioned(status, to, reason, v.actor));
    status = to;
  };
  const result: Fields = {
    incidentId: id,
    command: 'execute',
    step: action.step,
    mechanism: action.mechanism,
    idempotencyKey: action.idempotencyKey,
    outcome: saga.outcome,
    effect: asJson(saga.effect),
    ...(saga.failure ? { failure: asJson(saga.failure) } : {}),
    ...(saga.prediction
      ? { regressionPredictedAt: new Date(saga.prediction.at).toISOString() }
      : {}),
  };
  events.push({
    type: 'action.applied',
    payload: {
      idempotencyKey: action.idempotencyKey,
      step: action.step,
      mechanism: action.mechanism,
      outcome: saga.outcome,
      effect: asJson(saga.effect),
      requestKey: v.key,
      by: v.actor.name,
      ...(v.actor.userId ? { actorUserId: v.actor.userId } : {}),
      role: v.actor.role,
      result: { ...result },
    },
  });
  if (saga.outcome === 'failed') {
    const reason = `remediation failed at ${saga.failure?.step}: ${saga.failure?.reason}; compensations ran, no automatic retry`;
    move('ESCALATED', reason);
    events.push(ev.escalated(reason, evidenceIds(view)));
    messages.push({
      type: 'incident.escalated',
      payload: { incidentId: id, reason },
    });
  } else {
    move(
      'VERIFYING',
      `${action.mechanism} ${saga.outcome}; verifying cause removal and symptom resolution`,
    );
    messages.push({
      type: 'verification.requested',
      payload: { incidentId: id, step: action.step },
    });
  }
  result.status = status;
  const stored = await append(deps, id, view, {
    key: v.key,
    fingerprint,
    events,
    messages,
    result,
  });
  return { replayed: false, result: stored };
}

export interface VerifyOptions {
  sloPolicy: (service: string | undefined) => Promise<SloPolicy>;
  verification: VerificationPolicy;
  safety: SafetyPolicy;
}

function loadShed(view: IncidentView, id: string): RecoveryAction {
  const step = Math.max(...view.plan.map((a) => a.step)) + 1;
  const target = 'gateway-edge';
  return {
    step,
    level: 'circuit-break',
    title: `Hold load shedding at ${target}: admit traffic at the measured capacity and shed the excess with 503 + Retry-After until retries drain, then ramp back`,
    target,
    mechanism: 'load-shed',
    idempotencyClass: 'idempotent',
    reversibility: 'reversible',
    blastRadius: 'high',
    applicable: true,
    recommended: true,
    idempotencyKey: `${id}:circuit-break:load-shed:${target}`,
  };
}

/**
 * Verifies recovery (R12) from telemetry taken after the action, using the
 * SLO evaluator with a hold period. Verified -> closable; metastable (cause
 * removed, retries sustain the overload) -> a held load-shedding step, once;
 * failed -> compensate and escalate, never retry.
 */
export async function verifyIncident(
  deps: RemediationDeps,
  id: string,
  req: CommandRequest,
  o: VerifyOptions,
) {
  const v = validate(req, { stream: 'string' }, ['stream']);
  const view = await load(deps.store, id);
  const stream = (v.body.stream as string).trim();
  const fingerprint = canonical({ command: 'verify', body: { stream } });
  const prior = view.commands[v.key];
  if (prior) {
    if (prior.fingerprint === fingerprint)
      return { replayed: true, result: { ...prior.result, replayed: true } };
    throw new CommandError(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key was already used with a different request',
      { idempotencyKey: v.key },
    );
  }
  if (!VERIFIERS.includes(v.actor.role as OperatorRole))
    throw new CommandError('FORBIDDEN', `Role ${v.actor.role} may not verify`, {
      role: v.actor.role,
      allowedRoles: [...VERIFIERS],
    });
  if (view.status !== 'VERIFYING')
    throw new CommandError(
      'STATE_CONFLICT',
      `Cannot verify while the incident is ${view.status}`,
      {
        status: view.status,
        requiredStatus: ['VERIFYING'],
        allowedTransitions: [...allowed(view.status)],
      },
    );

  const post = await fixtureContext(deps.store, stream).catch(
    (err: unknown) => {
      if (err instanceof StreamNotFoundError)
        throw new CommandError('NOT_FOUND', 'Verification stream not found', {
          stream,
        });
      throw err;
    },
  );
  const w = isObject(post.evidence.window) ? post.evidence.window : {};
  const window = {
    start: Date.parse(text(w.start)),
    end: Date.parse(text(w.end)),
  };
  const effects = Object.values(view.applied);
  const lastEffect = effects.at(-1);
  const appliedAt = Number(
    lastEffect?.effect.syncedAt ?? lastEffect?.effect.at ?? view.incidentClock,
  );
  if (!Number.isFinite(window.start) || !Number.isFinite(window.end))
    throw new CommandError(
      'UNPROCESSABLE',
      'Verification telemetry has no window',
      { stream },
    );
  if (window.start < appliedAt)
    throw new CommandError(
      'UNPROCESSABLE',
      'Verification telemetry starts before the action took effect; it cannot show recovery',
      {
        stream,
        windowStart: new Date(window.start).toISOString(),
        actionEffectiveAt: new Date(appliedAt).toISOString(),
      },
    );

  const policy = await o.sloPolicy(undefined);
  const report = evaluateSlo(post.fixture, policy);
  const incident = await fixtureContext(deps.store, view.fixtureStream);
  const incidentReport = evaluateSlo(incident.fixture, policy);
  const cause = view.attribution?.cause;
  const causeKind = isObject(cause) ? text(cause.kind) : undefined;
  const causeChange =
    isObject(cause) && isObject(cause.change)
      ? incident.changes.find((c) => c.id === (cause.change as Fields).id)
      : undefined;
  const prediction = view.prediction?.at
    ? Date.parse(text(view.prediction.at))
    : null;
  const a = assessRecovery({
    report,
    window,
    postChanges: post.changes as ChangeEvent[],
    cause: causeChange,
    causeKind,
    effects,
    causeRemovedBefore: Boolean(
      isObject(view.verification?.causeRemoved) &&
      view.verification.causeRemoved.value,
    ),
    predictionAt: prediction,
    policy: o.verification,
  });
  const budget = budgetConsumed(incidentReport, report);
  const record: Fields = {
    stream,
    verdict: a.verdict,
    causeRemoved: asJson(a.causeRemoved),
    symptomResolved: asJson(a.symptomResolved),
    hold: asJson(a.hold),
    retryStorm: asJson(a.retryStorm),
    outage: a.outage,
    budget,
    checkedBy: v.actor.name,
    ...(v.actor.userId ? { actorUserId: v.actor.userId } : {}),
    checkedByRole: v.actor.role,
  };

  const events: DomainEvent[] = [];
  const messages: DomainEvent[] = [];
  let status: IncidentStatus = view.status;
  const move = (to: IncidentStatus, reason: string) => {
    events.push(ev.transitioned(status, to, reason, v.actor));
    status = to;
  };

  if (a.verdict === 'verified') {
    events.push({ type: 'recovery.verified', payload: record });
    messages.push({ type: 'recovery.verified', payload: { incidentId: id } });
  } else {
    events.push({ type: 'recovery.checked', payload: record });
    if (a.verdict === 'metastable') {
      const shed = view.plan.find((x) => x.mechanism === 'load-shed');
      if (shed && view.applied[shed.idempotencyKey]) {
        const reason = `symptom persists after load shedding (${a.symptomResolved.reason}); no further automatic steps`;
        move('ESCALATED', reason);
        events.push(ev.escalated(reason, [stream]));
      } else if (view.facts) {
        move('PLANNING', `metastable: ${a.retryStorm.reason}`);
        const next = loadShed(view, id);
        const plan = [
          ...view.plan.map((x) => ({ ...x, recommended: false })),
          next,
        ];
        events.push(ev.plan(plan, view.facts));
        const out = decideOutcome({
          from: status,
          plan,
          facts: view.facts,
          autonomy: view.autonomy,
          approval: 'none',
          executedKeys: Object.keys(view.applied),
          policy: o.safety,
          step: next.step,
          actor: v.actor,
        });
        events.push(...out.events);
        messages.push(...out.messages);
        status = out.status;
      }
    } else if (a.verdict === 'failed') {
      const comp = lastEffect
        ? await rollbackEffect(
            {
              action:
                view.plan.find(
                  (x) => view.applied[x.idempotencyKey] === lastEffect,
                ) ?? view.plan[0],
              effect: lastEffect.effect,
              incidentId: id,
              simulation: incident.simulation,
              at: window.end,
            },
            deps.gateway,
          )
        : [];
      events.push(...comp);
      const reason = a.outage
        ? `service fully down after remediation (error rate ${a.symptomResolved.errorRate}); previous revision re-applied, no automatic retry`
        : !a.causeRemoved.value
          ? `cause not removed: ${a.causeRemoved.reason}`
          : `symptom persists without a retry storm: ${a.symptomResolved.reason}`;
      move('ESCALATED', reason);
      events.push(
        ev.escalated(reason, [...evidenceIds(view), `verification:${stream}`]),
      );
      messages.push({
        type: 'incident.escalated',
        payload: { incidentId: id, reason },
      });
    }
  }
  const result: Fields = {
    incidentId: id,
    command: 'verify',
    status,
    previousStatus: view.status,
    verdict: a.verdict,
    causeRemoved: a.causeRemoved.value,
    symptomResolved: a.symptomResolved.value,
    holdSatisfied: a.hold.satisfied,
    recoveryVerified: a.verdict === 'verified',
  };
  events.push(ev.accepted('verify', v.key, fingerprint, result));
  const stored = await append(deps, id, view, {
    key: v.key,
    fingerprint,
    events,
    messages,
    result,
  });
  return { replayed: false, result: stored };
}

/** For the worker: incidents with a dispatched action that has no effect yet. */
export function pendingAction(view: IncidentView) {
  if (view.status !== 'EXECUTING') return undefined;
  return [...view.plan]
    .reverse()
    .find(
      (a) =>
        view.dispatched.includes(a.idempotencyKey) &&
        !view.applied[a.idempotencyKey],
    );
}

export { validateRequest };
