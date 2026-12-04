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
  dispatched: string[];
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
    kind: 'attribution' | 'plan' | 'closure' | 'autonomy',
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
      return 'recovery verified';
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
        dispatched: [],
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
        v.status = transition(v.status, to);
        break;
      }
      case 'attribution.recorded':
        v.attribution = p.attribution as Fields;
        v.blastRadius = p.blastRadius as Fields;
        break;
      case 'plan.proposed':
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
        break;
      case 'action.dispatched':
        v.dispatched.push(text(p.idempotencyKey));
        break;
      case 'recovery.verified':
        v.recoveryVerified = true;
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
