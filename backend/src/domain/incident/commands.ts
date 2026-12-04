import type {
  DomainEvent,
  Fields,
  Json,
} from '../entities/audit-event.entity.js';
import type { IncidentStatus } from '../state-machine/incident-status.enum.js';
import { allowed } from '../state-machine/lifecycle.js';
import { checkPermission, type Permission } from '../auth/rbac.js';
import {
  AUTONOMY_LEVELS,
  evaluateAction,
  type ActionSafety,
  type Approval,
  type AutonomyLevel,
  type SafetyPolicy,
} from '../safety-chain/guards.js';
import type { SafetyFacts } from '../safety-chain/facts.js';
import type { RecoveryAction } from '../safety-chain/recovery-ladder.js';
import {
  canonical,
  ev,
  OPERATOR_ROLES,
  text,
  type Actor,
  type IncidentView,
  type OperatorRole,
} from './incident.js';

export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNPROCESSABLE'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'IDEMPOTENCY_CONFLICT'
  | 'APPROVAL_CONFLICT'
  | 'STATE_CONFLICT';

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  UNPROCESSABLE: 422,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  IDEMPOTENCY_CONFLICT: 409,
  APPROVAL_CONFLICT: 409,
  STATE_CONFLICT: 409,
};

/** Every refusal is `{ error, message, detail }`; the three 409s are told apart by `error`. */
export class CommandError extends Error {
  readonly status: number;
  constructor(
    readonly error: ErrorCode,
    message: string,
    readonly detail: Fields = {},
  ) {
    super(message);
    this.status = STATUS[error];
  }
  body() {
    return { error: this.error, message: this.message, detail: this.detail };
  }
}

/* ---------- Deciding what happens after planning or approval ---------- */

export interface Outcome {
  events: DomainEvent[];
  messages: DomainEvent[];
  status: IncidentStatus;
  safety: ActionSafety[];
  decision: string;
}

const PLATFORM: Actor = { name: 'cha-bagan-ops', role: 'platform' };

/** Runs the safety chain over every applicable action and moves the incident on the recommended one. */
export function decideOutcome(o: {
  from: IncidentStatus;
  plan: RecoveryAction[];
  facts: SafetyFacts;
  autonomy: AutonomyLevel;
  approval: Approval;
  approvedBy?: string;
  executedKeys: string[];
  policy: SafetyPolicy;
  step?: number;
  actor?: Actor;
}): Outcome {
  const safety = o.plan
    .filter((a) => a.applicable)
    .map((action) =>
      evaluateAction({
        action,
        facts: o.facts,
        autonomy: o.autonomy,
        approval:
          o.step === undefined || o.step === action.step ? o.approval : 'none',
        approvedBy: o.approvedBy,
        executedKeys: o.executedKeys,
        policy: o.policy,
      }),
    );
  const chosen =
    o.plan.find((a) => a.step === o.step) ?? o.plan.find((a) => a.recommended);
  const result = safety.find((s) => s.step === chosen?.step);
  const events: DomainEvent[] = [];
  const messages: DomainEvent[] = [];
  const actor = o.actor ?? PLATFORM;
  const decision = result?.decision ?? 'escalate';
  events.push(ev.safety(safety, decision, o.approval));
  for (const g of result?.guards ?? [])
    if (
      g.order <= 6 &&
      (g.verdict === 'require-approval' ||
        g.verdict === 'block' ||
        g.verdict === 'escalate')
    )
      events.push(
        ev.refused({
          step: result!.step,
          guard: g.guard,
          verdict: g.verdict,
          reason: g.reason,
          ...(g.principal ? { principal: g.principal } : {}),
          ...(g.ageMinutes !== undefined ? { ageMinutes: g.ageMinutes } : {}),
          action: chosen?.title ?? '',
        }),
      );
  let status = o.from;
  const move = (to: IncidentStatus, reason: string) => {
    events.push(ev.transitioned(status, to, reason, actor));
    status = to;
  };
  if (!chosen || !result) {
    move('ESCALATED', 'no applicable recovery action');
    events.push(ev.escalated('no applicable recovery action', []));
  } else if (decision === 'escalate') {
    const g = result.guards.find((x) => x.verdict === 'escalate')!;
    move('ESCALATED', `${g.guard}: ${g.reason}`);
    events.push(ev.escalated(g.reason, g.evidence ?? [], g.guard));
    messages.push({
      type: 'incident.escalated',
      payload: { step: chosen.step, guard: g.guard, reason: g.reason },
    });
  } else if (decision === 'refused') {
    const g = result.guards.find((x) => x.verdict === 'block')!;
    move('ESCALATED', `step ${chosen.step} refused by ${g.guard}: ${g.reason}`);
    events.push(ev.escalated(g.reason, g.evidence ?? [], g.guard));
    messages.push({
      type: 'incident.escalated',
      payload: { step: chosen.step, guard: g.guard, reason: g.reason },
    });
  } else if (decision === 'await-approval') {
    if (status !== 'AWAITING_APPROVAL')
      move(
        'AWAITING_APPROVAL',
        `step ${chosen.step} needs a human: ${result.guards
          .filter((g) => g.verdict === 'require-approval')
          .map((g) => g.guard)
          .join(', ')}`,
      );
    messages.push({
      type: 'approval.requested',
      payload: { step: chosen.step, action: chosen.title },
    });
  } else {
    move('EXECUTING', `step ${chosen.step} cleared all 8 guards`);
    events.push(ev.dispatched(chosen));
    messages.push({
      type: 'action.dispatch',
      payload: {
        step: chosen.step,
        idempotencyKey: chosen.idempotencyKey,
        mechanism: chosen.mechanism,
        target: chosen.target,
      },
    });
  }
  return { events, messages, status, safety, decision };
}

/* ---------- Human commands ---------- */

export type CommandName =
  | 'attribution-decision'
  | 'plan-decision'
  | 'escalate'
  | 'closure'
  | 'autonomy'
  | 'resume'
  | 'reopen'
  | 'severity';

const SEVERITY_LEVELS = [
  'SEV-1',
  'SEV-2',
  'SEV-3',
  'UNATTRIBUTED',
] as const;

interface Spec {
  roles: readonly OperatorRole[];
  states: readonly IncidentStatus[];
  fields: Record<
    string,
    { type: 'string' | 'number'; required?: boolean; oneOf?: readonly string[] }
  >;
}

const DECIDERS: readonly OperatorRole[] = ['SRE', 'Platform', 'Service Owner'];
export const SPECS: Record<CommandName, Spec> = {
  'attribution-decision': {
    roles: DECIDERS,
    states: ['ATTRIBUTED', 'NEEDS_REVIEW', 'PLANNING', 'AWAITING_APPROVAL'],
    fields: {
      decision: {
        type: 'string',
        required: true,
        oneOf: ['confirm', 'correct'],
      },
      note: { type: 'string' },
    },
  },
  'plan-decision': {
    roles: DECIDERS,
    states: ['AWAITING_APPROVAL'],
    fields: {
      decision: {
        type: 'string',
        required: true,
        oneOf: ['approve', 'reject'],
      },
      step: { type: 'number' },
      note: { type: 'string' },
    },
  },
  escalate: {
    roles: OPERATOR_ROLES,
    states: [
      'DETECTED',
      'ATTRIBUTING',
      'ATTRIBUTED',
      'NEEDS_REVIEW',
      'PLANNING',
      'AWAITING_APPROVAL',
      'EXECUTING',
      'VERIFYING',
    ],
    fields: { reason: { type: 'string', required: true } },
  },
  // RESOLVED only from VERIFYING (with recovery_verified), never from ESCALATED.
  closure: {
    roles: ['SRE', 'Platform'],
    states: ['VERIFYING'],
    fields: { note: { type: 'string' } },
  },
  // A human takes ownership of an escalated incident: ESCALATED -> PLANNING.
  resume: {
    roles: DECIDERS,
    states: ['ESCALATED'],
    fields: { note: { type: 'string' } },
  },
  // Recovery did not hold: RESOLVED -> ATTRIBUTING, closure kept in history.
  reopen: {
    roles: DECIDERS,
    states: ['RESOLVED'],
    fields: { reason: { type: 'string', required: true } },
  },
  autonomy: {
    roles: ['SRE', 'Platform'],
    states: [
      'DETECTED',
      'ATTRIBUTING',
      'ATTRIBUTED',
      'NEEDS_REVIEW',
      'PLANNING',
      'AWAITING_APPROVAL',
      'EXECUTING',
      'VERIFYING',
      'ESCALATED',
    ],
    fields: {
      level: { type: 'string', required: true, oneOf: AUTONOMY_LEVELS },
      note: { type: 'string' },
    },
  },
  severity: {
    roles: DECIDERS,
    states: [
      'DETECTED',
      'ATTRIBUTING',
      'ATTRIBUTED',
      'NEEDS_REVIEW',
      'PLANNING',
      'AWAITING_APPROVAL',
      'EXECUTING',
      'VERIFYING',
      'ESCALATED',
    ],
    fields: {
      severity: { type: 'string', required: true, oneOf: SEVERITY_LEVELS },
      reason: { type: 'string', required: true },
    },
  },
};

export interface CommandRequest {
  idempotencyKey: unknown;
  actor: unknown;
  role: unknown;
  actorUserId?: unknown;
  teamId?: unknown;
  incidentTeams?: readonly string[];
  body: unknown;
}

const KEY = /^[A-Za-z0-9._:-]{1,128}$/;

/** Step 1: field presence and type (400), then allowed values (422). */
export function validateRequest(command: CommandName, req: CommandRequest) {
  const spec = SPECS[command];
  const missing: string[] = [];
  const wrongType: string[] = [];
  const invalid: Fields = {};
  if (typeof req.idempotencyKey !== 'string' || !req.idempotencyKey)
    missing.push('Idempotency-Key');
  if (typeof req.role !== 'string' || !req.role)
    missing.push('X-Operator-Role');
  const body: Fields =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Fields)
      : {};
  if (
    req.body !== undefined &&
    req.body !== null &&
    (typeof req.body !== 'object' || Array.isArray(req.body))
  )
    wrongType.push('body');
  for (const [name, f] of Object.entries(spec.fields)) {
    const v = body[name];
    if (v === undefined || v === null) {
      if (f.required) missing.push(name);
      continue;
    }
    if (typeof v !== f.type) wrongType.push(name);
    else if (f.oneOf && !f.oneOf.includes(v as string))
      invalid[name] = { got: v, allowed: [...f.oneOf] };
  }
  if (missing.length || wrongType.length)
    throw new CommandError('VALIDATION_FAILED', 'Missing or mistyped fields', {
      missing,
      wrongType,
    });
  if (typeof req.idempotencyKey === 'string' && !KEY.test(req.idempotencyKey))
    invalid['Idempotency-Key'] = {
      got: req.idempotencyKey,
      allowed: 'A-Z a-z 0-9 . _ : -, 1-128 chars',
    };
  if (!OPERATOR_ROLES.includes(req.role as OperatorRole))
    invalid['X-Operator-Role'] = {
      got: req.role as Json,
      allowed: [...OPERATOR_ROLES],
    };
  if (Object.keys(invalid).length)
    throw new CommandError(
      'UNPROCESSABLE',
      'Field values are not allowed',
      invalid,
    );
  const actor =
    typeof req.actor === 'string' && req.actor.trim()
      ? req.actor.trim().slice(0, 64)
      : 'anonymous';
  const userId =
    typeof req.actorUserId === 'string' && req.actorUserId.trim()
      ? req.actorUserId.trim().slice(0, 128)
      : undefined;
  const teamId =
    typeof req.teamId === 'string' && req.teamId.trim()
      ? req.teamId.trim().slice(0, 64)
      : undefined;
  const fingerprint = canonical({ command, body });
  return {
    key: req.idempotencyKey as string,
    actor: {
      name: actor,
      role: req.role as OperatorRole,
      ...(userId ? { userId } : {}),
      ...(teamId ? { teamId } : {}),
    } satisfies Actor,
    body,
    fingerprint,
  };
}

export interface CommandContext {
  now: Date;
  policy: SafetyPolicy;
}

export type CommandResult =
  | { replayed: true; result: Fields }
  | {
      replayed: false;
      result: Fields;
      events: DomainEvent[];
      messages: DomainEvent[];
      expectedVersion: number;
      key: string;
      fingerprint: string;
    };

/**
 * Validates and applies a human command in the mandated order:
 * (1) fields 400/422, (2) identifier 404, (3) idempotency replay 200 / 409,
 * (4) role 403 and approval 409, (5) state precondition 409.
 */
export function handleCommand(
  command: CommandName,
  id: string,
  view: IncidentView | undefined,
  req: CommandRequest,
  ctx: CommandContext,
): CommandResult {
  const spec = SPECS[command];
  const v = validateRequest(command, req);
  if (!view)
    throw new CommandError('NOT_FOUND', `Incident ${id} not found`, {
      incidentId: id,
    });

  const prior = view.commands[v.key];
  if (prior) {
    if (prior.fingerprint === v.fingerprint && prior.command === command)
      return { replayed: true, result: { ...prior.result, replayed: true } };
    throw new CommandError(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key was already used with a different request',
      {
        idempotencyKey: v.key,
        originalCommand: prior.command,
      },
    );
  }

  if (!spec.roles.includes(v.actor.role as OperatorRole))
    throw new CommandError(
      'FORBIDDEN',
      `Role ${v.actor.role} may not ${command}`,
      { role: v.actor.role, allowedRoles: [...spec.roles] },
    );

  const permissionMap: Partial<Record<CommandName, Permission>> = {
    'attribution-decision': 'attribution:decide',
    'plan-decision': 'remediation:decide',
    autonomy: 'autonomy:control',
    closure: 'incident:close',
  };
  const permission = permissionMap[command];
  if (permission && (v.actor.userId || v.actor.teamId)) {
    const authz = checkPermission(
      { role: v.actor.role, teamId: v.actor.teamId ?? null },
      permission,
      req.incidentTeams ?? [],
    );
    if (!authz.allowed) {
      throw new CommandError('FORBIDDEN', authz.reason ?? `Role ${v.actor.role} may not ${command}`, {
        role: v.actor.role,
        teamId: v.actor.teamId ?? null,
        incidentTeams: req.incidentTeams ? [...req.incidentTeams] : [],
      });
    }
  }
  const decided =
    command === 'plan-decision'
      ? view.decisions.plan
      : command === 'attribution-decision'
        ? view.decisions.attribution
        : command === 'closure'
          ? view.decisions.closure
          : null;
  if (decided)
    throw new CommandError(
      'APPROVAL_CONFLICT',
      `A human already recorded the ${command.replace('-decision', '')} decision`,
      {
        decision: decided.value,
        by: decided.actor,
        role: decided.role,
        at: decided.at,
      },
    );

  if (!spec.states.includes(view.status))
    throw new CommandError(
      'STATE_CONFLICT',
      `Cannot ${command} while the incident is ${view.status}`,
      {
        status: view.status,
        requiredStatus: [...spec.states],
        allowedTransitions: [...allowed(view.status)],
      },
    );
  if (command === 'closure' && !view.recoveryVerified)
    throw new CommandError(
      'STATE_CONFLICT',
      'Closure requires a recovery_verified record',
      {
        status: view.status,
        precondition: 'recovery_verified',
        satisfied: false,
      },
    );

  const at = ctx.now.toISOString();
  const note =
    typeof v.body.note === 'string' ? v.body.note.slice(0, 500) : undefined;
  const decision = (value: string) => ({
    value,
    actor: v.actor.name,
    ...(v.actor.userId ? { actorUserId: v.actor.userId } : {}),
    role: v.actor.role,
    ...(v.actor.teamId ? { teamId: v.actor.teamId } : {}),
    at,
    ...(note ? { note } : {}),
  });
  const events: DomainEvent[] = [];
  const messages: DomainEvent[] = [];
  let status = view.status;
  const move = (to: IncidentStatus, reason: string) => {
    events.push(ev.transitioned(status, to, reason, v.actor));
    status = to;
  };
  const replan = (approval: Approval, step?: number) => {
    if (!view.facts) return;
    const out = decideOutcome({
      from: status,
      plan: view.plan,
      facts: view.facts,
      autonomy: view.autonomy,
      approval,
      approvedBy:
        approval === 'approved'
          ? `${v.actor.name} (${v.actor.role})`
          : undefined,
      executedKeys: view.dispatched,
      policy: ctx.policy,
      step,
      actor: v.actor,
    });
    events.push(...out.events);
    messages.push(...out.messages);
    status = out.status;
  };

  switch (command) {
    case 'attribution-decision': {
      const value = text(v.body.decision);
      events.push(ev.decision('attribution', decision(value)));
      if (view.status === 'NEEDS_REVIEW') {
        move('PLANNING', `attribution ${value}ed by ${v.actor.name}`);
        replan('none');
      }
      break;
    }
    case 'plan-decision': {
      const value = text(v.body.decision);
      const step = typeof v.body.step === 'number' ? v.body.step : undefined;
      if (
        step !== undefined &&
        !view.plan.some((a) => a.step === step && a.applicable)
      )
        throw new CommandError(
          'UNPROCESSABLE',
          `Step ${step} is not an applicable action in this plan`,
          {
            step,
            applicableSteps: view.plan
              .filter((a) => a.applicable)
              .map((a) => a.step),
          },
        );
      events.push(
        ev.decision(
          'plan',
          decision(
            value === 'approve'
              ? `approved${step ? ` step ${step}` : ''}`
              : 'rejected',
          ),
        ),
      );
      if (value === 'approve') replan('approved', step);
      else {
        move(
          'NEEDS_REVIEW',
          `plan rejected by ${v.actor.name}${note ? `: ${note}` : ''}; the attribution and plan go back to human review`,
        );
        messages.push({
          type: 'review.requested',
          payload: {
            incidentId: id,
            reason: 'plan rejected',
            by: v.actor.name,
          },
        });
      }
      break;
    }
    case 'escalate': {
      const reason = text(v.body.reason).slice(0, 500);
      move('ESCALATED', `escalated by ${v.actor.name}: ${reason}`);
      events.push(ev.escalated(reason, []));
      messages.push({
        type: 'incident.escalated',
        payload: { by: v.actor.name, reason },
      });
      break;
    }
    case 'closure': {
      events.push(ev.decision('closure', decision('closed')));
      const budget = (view.verification?.budget ?? null) as Fields | null;
      events.push({
        type: 'budget.recorded',
        payload: budget ?? {
          consumedFraction: null,
          note: 'no SLI measurement recorded',
        },
      });
      move('RESOLVED', `closed by ${v.actor.name}`);
      break;
    }
    case 'autonomy':
      events.push(ev.decision('autonomy', decision(text(v.body.level))));
      break;
    case 'resume': {
      const prior = view.escalation;
      events.push(ev.decision('owner', decision('resumed')));
      move(
        'PLANNING',
        `ownership resumed by ${v.actor.name} (${v.actor.role}); escalated because: ${prior?.reason ?? 'unknown'}`,
      );
      // Human-owned from here: nothing runs until a human approves a step.
      move(
        'AWAITING_APPROVAL',
        `human-owned: every step needs explicit approval from ${v.actor.name}`,
      );
      messages.push({
        type: 'approval.requested',
        payload: {
          incidentId: id,
          owner: v.actor.name,
          resumedFrom: 'ESCALATED',
        },
      });
      break;
    }
    case 'reopen': {
      const reason = text(v.body.reason).slice(0, 500);
      events.push(ev.decision('reopen', decision(`reopened: ${reason}`)));
      move('ATTRIBUTING', `reopened by ${v.actor.name}: ${reason}`);
      move(
        'NEEDS_REVIEW',
        'recovery did not hold; the prior attribution needs human review before re-planning',
      );
      messages.push({
        type: 'incident.reopened',
        payload: { incidentId: id, by: v.actor.name, reason },
      });
      break;
    }
    case 'severity': {
      const nextSeverity = text(v.body.severity);
      const reason = text(v.body.reason).slice(0, 500);
      events.push(
        ev.severityChanged({
          from: view.severity,
          to: nextSeverity,
          reason,
          actor: v.actor.name,
          role: v.actor.role,
          at: ctx.now.toISOString(),
        }),
      );
      messages.push({
        type: 'severity.changed',
        payload: {
          incidentId: id,
          from: view.severity,
          to: nextSeverity,
          reason,
          by: v.actor.name,
        },
      });
      break;
    }
  }
  const result: Fields = {
    incidentId: id,
    command,
    status,
    previousStatus: view.status,
    actor: v.actor.name,
    role: v.actor.role,
    ...(command === 'severity'
      ? {
          severity: text(v.body.severity),
          previousSeverity: view.severity,
        }
      : {}),
    ...(command === 'closure'
      ? { errorBudgetConsumed: (view.verification?.budget ?? null) as Json }
      : {}),
  };
  events.push(ev.accepted(command, v.key, v.fingerprint, result));
  messages.push({ type: 'incident.updated', payload: result });
  return {
    replayed: false,
    result,
    events,
    messages,
    expectedVersion: view.version,
    key: v.key,
    fingerprint: v.fingerprint,
  };
}
