import type {
  DomainEvent,
  Fields,
  Json,
  RecordedEvent,
} from '../entities/audit-event.entity.js';
import {
  incidentStatuses,
  type IncidentStatus,
} from '../state-machine/incident-status.enum.js';
import { transition } from '../state-machine/lifecycle.js';
import type { RecoveryAction } from '../safety-chain/recovery-ladder.js';
import type { ActionSafety, AutonomyLevel } from '../safety-chain/guards.js';
import type { SafetyFacts } from '../safety-chain/facts.js';

export const INCIDENT_PREFIX = 'incident/';

/** Display text for a stored JSON value. */
export function text(v: Json | undefined): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return `${v}`;
  return v === undefined ? '' : JSON.stringify(v);
}

export type OperatorRole = 'SRE' | 'Platform' | 'Service Owner' | 'Manager';
export const OPERATOR_ROLES: readonly OperatorRole[] = [
  'SRE',
  'Platform',
  'Service Owner',
  'Manager',
];

export interface Actor {
  name: string;
  role: OperatorRole | 'platform';
}

export interface HumanDecision {
  value: string;
  actor: string;
  role: string;
  at: string;
  note?: string;
}

/** Read model rebuilt from the incident's event stream (CQRS projection). */
export interface IncidentView {
  id: string;
  version: number;
  fixtureStream: string;
  service: string;
  /** Processing state: what the platform is doing. */
  status: IncidentStatus;
  /** Human decision state, kept apart from processing state. */
  decisions: {
    attribution: HumanDecision | null;
    plan: HumanDecision | null;
    closure: HumanDecision | null;
  };
  autonomy: AutonomyLevel;
  severity: string;
  detectedAt: string;
  incidentClock: number;
  attribution: Fields | null;
  blastRadius: Fields | null;
  plan: RecoveryAction[];
  facts: SafetyFacts | null;
  safety: ActionSafety[];
  decision: string | null;
  escalation: { reason: string; guard?: string; evidence: string[] } | null;
  /** Every escalation, oldest first (kept when a human resumes). */
  escalations: {
    reason: string;
    guard?: string;
    evidence: string[];
    at: string;
  }[];
  /** Human who took ownership after an escalation. */
  owner: HumanDecision | null;
  /** Earlier decision rounds, archived when a rejection, resume or reopen starts a new one. */
  rounds: {
    endedBy: string;
    at: string;
    decisions: IncidentView['decisions'];
    verification: Fields | null;
    budget: Fields | null;
  }[];
  reopened: number;
  /** Phase 7: agent runs, full trajectories and flagged prompt injections. */
  agent: { runs: Fields[]; trajectory: Fields[]; injections: Fields[] };
  dispatched: string[];
  /** Phase 6: executed actions by idempotency key (one effect each). */
  applied: Record<
    string,
    {
      step: number;
      mechanism: string;
      outcome: string;
      effect: Fields;
      result: Fields;
    }
  >;
  replays: number;
  saga: { name: string; status: string; at: string; detail: Fields }[];
  prediction: Fields | null;
  verification: Fields | null;
  budget: Fields | null;
  recoveryVerified: boolean;
  commands: Record<
    string,
    { command: string; fingerprint: string; result: Fields }
  >;
  timeline: { version: number; type: string; at: string; summary: string }[];
}

export const incidentStream = (id: string) => `${INCIDENT_PREFIX}${id}`;

/** FNV-1a (64-bit) for deterministic incident IDs from stream + idempotency key. */
export function fnv1a(text: string) {
  let h = 0xcbf29ce484222325n;
  for (const ch of new TextEncoder().encode(text)) {
    h ^= BigInt(ch);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

/** Canonical JSON (sorted keys) used as the request fingerprint for idempotency. */
export function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

const asJson = <T>(v: T) => JSON.parse(JSON.stringify(v)) as Json;

export const ev = {
  detected: (p: {
    incidentId: string;
    fixtureStream: string;
    service: string;
    severity: string;
    autonomy: AutonomyLevel;
    detectedAt: string;
    incidentClock: number;
    actor: Actor;
  }): DomainEvent => ({
    type: 'incident.detected',
    payload: asJson(p) as Fields,
  }),
  transitioned: (
    from: IncidentStatus,
    to: IncidentStatus,
    reason: string,
    actor: Actor,
  ): DomainEvent => ({
    type: 'incident.transitioned',
    payload: { from, to, reason, actor: asJson(actor) },
  }),
  attribution: (attribution: Json, blastRadius: Json): DomainEvent => ({
    type: 'attribution.recorded',
    payload: { attribution, blastRadius },
  }),
  plan: (actions: RecoveryAction[], facts: SafetyFacts): DomainEvent => ({
    type: 'plan.proposed',
    payload: { actions: asJson(actions), facts: asJson(facts) },
  }),
  safety: (
    results: ActionSafety[],
    decision: string,
    approval: string,
  ): DomainEvent => ({
    type: 'safety.evaluated',
    payload: { results: asJson(results), decision, approval },
  }),
  refused: (p: Fields): DomainEvent => ({ type: 'safety.refused', payload: p }),
  decision: (
    kind: 'attribution' | 'plan' | 'closure' | 'autonomy' | 'owner' | 'reopen',
    d: HumanDecision,
  ): DomainEvent => ({
    type: 'decision.recorded',
    payload: { kind, ...(asJson(d) as Fields) },
  }),
  escalated: (
    reason: string,
    evidence: string[],
    guard?: string,
  ): DomainEvent => ({
    type: 'incident.escalated',
    payload: { reason, evidence, ...(guard ? { guard } : {}) },
  }),
  dispatched: (action: RecoveryAction): DomainEvent => ({
    type: 'action.dispatched',
    payload: {
      step: action.step,
      idempotencyKey: action.idempotencyKey,
      level: action.level,
      mechanism: action.mechanism,
      target: action.target,
    },
  }),
  accepted: (
    command: string,
    key: string,
    fingerprint: string,
    result: Fields,
  ): DomainEvent => ({
    type: 'command.accepted',
    payload: { command, idempotencyKey: key, fingerprint, result },
  }),
};

function summary(e: DomainEvent): string {
  const p = e.payload;
  switch (e.type) {
    case 'incident.detected':
      return `detected on ${text(p.service)} (${text(p.severity)}), autonomy ${text(p.autonomy)}`;
    case 'incident.transitioned':
      return `${text(p.from)} -> ${text(p.to)}: ${text(p.reason)}`;
    case 'attribution.recorded': {
      const a = p.attribution as Fields;
      const cause = a?.cause as Fields | null;
      return `${text(a?.status)}${cause ? `: ${text(cause.summary)}` : ''}`;
    }
    case 'plan.proposed':
      return `${(p.actions as Json[]).length} ladder steps proposed`;
    case 'safety.evaluated':
      return `safety chain: ${text(p.decision)}`;
    case 'safety.refused':
      return `${text(p.guard)} refused step ${text(p.step)}: ${text(p.reason)}`;
    case 'decision.recorded':
      return `${text(p.actor)} (${text(p.role)}) ${text(p.kind)}: ${text(p.value)}`;
    case 'incident.escalated':
      return `escalated: ${text(p.reason)}`;
    case 'action.dispatched':
      return `dispatched step ${text(p.step)} (${text(p.mechanism)}) key ${text(p.idempotencyKey)}`;
    case 'recovery.verified':
      return `recovery verified: cause_removed=${text((p.causeRemoved as Fields)?.value)}, symptom_resolved=${text((p.symptomResolved as Fields)?.value)}`;
    case 'recovery.checked':
      return `recovery check: cause_removed=${text((p.causeRemoved as Fields)?.value)}, symptom_resolved=${text((p.symptomResolved as Fields)?.value)} (${text(p.verdict)})`;
    case 'action.applied':
      return `applied step ${text(p.step)} (${text(p.mechanism)}): ${text(p.outcome)}`;
    case 'action.replayed':
      return `action_replayed: key ${text(p.idempotencyKey)} already applied; original outcome returned, no second effect`;
    case 'saga.step':
      return `saga ${text(p.name)} ${text(p.status)}${p.reason ? `: ${text(p.reason)}` : ''}`;
    case 'saga.compensated':
      return `compensation for ${text(p.step)}: ${p.ok ? 'done' : 'FAILED'}`;
    case 'regression.predicted':
      return `regression predicted at ${text(p.at)}: ${text(p.reason)}`;
    case 'agent.step':
      return `agent step ${text(p.step)}: ${p.tool ? `tool ${text(p.tool)}` : 'no tool'}; ${text(p.reflection)}`;
    case 'agent.injection.flagged':
      return `prompt injection flagged in ${text(p.source)} ${text(p.id)}: treated as data`;
    case 'agent.completed':
      return `agent run ${text(p.runId)} ${text(p.outcome)}${p.stop && typeof p.stop === 'object' && !Array.isArray(p.stop) ? ` (${text(p.stop.guard)})` : ''}`;
    case 'budget.recorded':
      return `error budget consumed: ${text(p.consumedFraction)} of the period budget`;
    case 'command.accepted':
      return `command ${text(p.command)} accepted (key ${text(p.idempotencyKey)})`;
    default:
      return e.type;
  }
}

/** Replays the stream. Status changes only through the lifecycle table. */
export function project(
  id: string,
  history: readonly RecordedEvent[],
): IncidentView | undefined {
  let v: IncidentView | undefined;
  for (const e of history) {
    const p = e.payload;
    if (e.type === 'incident.detected') {
      v = {
        id,
        version: e.version,
        fixtureStream: text(p.fixtureStream),
        service: text(p.service),
        status: 'DETECTED',
        decisions: { attribution: null, plan: null, closure: null },
        autonomy: p.autonomy as AutonomyLevel,
        severity: text(p.severity),
        detectedAt: text(p.detectedAt),
        incidentClock: Number(p.incidentClock),
        attribution: null,
        blastRadius: null,
        plan: [],
        facts: null,
        safety: [],
        decision: null,
        escalation: null,
        escalations: [],
        owner: null,
        rounds: [],
        reopened: 0,
        agent: { runs: [], trajectory: [], injections: [] },
        dispatched: [],
        applied: {},
        replays: 0,
        saga: [],
        prediction: null,
        verification: null,
        budget: null,
        recoveryVerified: false,
        commands: {},
        timeline: [],
      };
    }
    if (!v) continue;
    v.version = e.version;
    v.timeline.push({
      version: e.version,
      type: e.type,
      at:
        e.recordedAt instanceof Date
          ? e.recordedAt.toISOString()
          : text(e.recordedAt),
      summary: summary(e),
    });
    switch (e.type) {
      case 'incident.transitioned': {
        const to = incidentStatuses.find((s) => s === p.to);
        if (!to || p.from !== v.status)
          throw new Error('Corrupt incident history');
        const from = v.status;
        v.status = transition(v.status, to);
        const at =
          e.recordedAt instanceof Date
            ? e.recordedAt.toISOString()
            : text(e.recordedAt);
        const archive = (endedBy: string) => {
          v!.rounds.push({
            endedBy,
            at,
            decisions: { ...v!.decisions },
            verification: v!.verification,
            budget: v!.budget,
          });
        };
        // A new decision round starts; the old one stays in `rounds` and the event log.
        if (from === 'AWAITING_APPROVAL' && to === 'NEEDS_REVIEW') {
          archive('plan rejected');
          v.decisions = { attribution: null, plan: null, closure: null };
        } else if (from === 'ESCALATED' && to === 'PLANNING') {
          archive('ownership resumed');
          v.decisions = { ...v.decisions, plan: null };
        } else if (from === 'RESOLVED' && to === 'ATTRIBUTING') {
          archive('reopened');
          v.decisions = { attribution: null, plan: null, closure: null };
          v.recoveryVerified = false;
          v.verification = null;
          v.reopened += 1;
        }
        break;
      }
      case 'attribution.recorded':
        v.attribution = p.attribution as Fields;
        v.blastRadius = p.blastRadius as Fields;
        break;
      case 'plan.proposed':
        // A new plan needs its own human decision.
        if (v.plan.length) v.decisions.plan = null;
        v.plan = p.actions as unknown as RecoveryAction[];
        v.facts = p.facts as unknown as SafetyFacts;
        break;
      case 'safety.evaluated':
        v.safety = p.results as unknown as ActionSafety[];
        v.decision = text(p.decision);
        break;
      case 'decision.recorded': {
        const d = {
          value: text(p.value),
          actor: text(p.actor),
          role: text(p.role),
          at: text(p.at),
          ...(p.note ? { note: text(p.note) } : {}),
        };
        if (p.kind === 'autonomy') v.autonomy = d.value as AutonomyLevel;
        else if (p.kind === 'owner') v.owner = d;
        else if (
          p.kind === 'attribution' ||
          p.kind === 'plan' ||
          p.kind === 'closure'
        )
          v.decisions[p.kind] = d;
        break;
      }
      case 'incident.escalated':
        v.escalation = {
          reason: text(p.reason),
          evidence: Array.isArray(p.evidence) ? p.evidence.map(String) : [],
          ...(p.guard ? { guard: text(p.guard) } : {}),
        };
        v.escalations.push({
          ...v.escalation,
          at:
            e.recordedAt instanceof Date
              ? e.recordedAt.toISOString()
              : text(e.recordedAt),
        });
        break;
      case 'action.dispatched':
        v.dispatched.push(text(p.idempotencyKey));
        break;
      case 'recovery.verified':
        v.recoveryVerified = true;
        v.verification = p;
        break;
      case 'recovery.checked':
        v.verification = p;
        break;
      case 'action.applied':
        v.applied[text(p.idempotencyKey)] = {
          step: Number(p.step),
          mechanism: text(p.mechanism),
          outcome: text(p.outcome),
          effect: (p.effect ?? {}) as Fields,
          result: (p.result ?? {}) as Fields,
        };
        break;
      case 'action.replayed':
        v.replays += 1;
        break;
      case 'saga.step':
      case 'saga.compensated':
        v.saga.push({
          name: text(p.name ?? p.step),
          status:
            e.type === 'saga.compensated'
              ? p.ok
                ? 'compensated'
                : 'compensation-failed'
              : text(p.status),
          at:
            e.recordedAt instanceof Date
              ? e.recordedAt.toISOString()
              : text(e.recordedAt),
          detail: p,
        });
        break;
      case 'regression.predicted':
        v.prediction = p;
        break;
      case 'budget.recorded':
        v.budget = p;
        break;
      case 'agent.step':
        v.agent.trajectory.push(p);
        break;
      case 'agent.injection.flagged':
        v.agent.injections.push(p);
        break;
      case 'agent.completed':
        v.agent.runs.push(p);
        break;
      case 'command.accepted':
        v.commands[text(p.idempotencyKey)] = {
          command: text(p.command),
          fingerprint: text(p.fingerprint),
          result: p.result as Fields,
        };
        break;
    }
  }
  return v;
}
