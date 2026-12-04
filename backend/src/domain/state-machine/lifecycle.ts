import type { IncidentStatus } from './incident-status.enum.js';

/**
 * The incident lifecycle (Section 9). The table is the only source of legal
 * moves: `Next<S>` makes an illegal target a compile error, and `transition`
 * rejects it at runtime for values that arrive as data (HTTP, replayed events).
 */
export const TRANSITIONS = {
  DETECTED: ['ATTRIBUTING', 'ESCALATED'],
  ATTRIBUTING: ['ATTRIBUTED', 'NEEDS_REVIEW', 'ESCALATED'],
  ATTRIBUTED: ['PLANNING', 'ESCALATED'],
  // A human confirms or corrects the attribution before planning resumes.
  NEEDS_REVIEW: ['ATTRIBUTING', 'PLANNING', 'ESCALATED'],
  PLANNING: ['AWAITING_APPROVAL', 'EXECUTING', 'ESCALATED'],
  // Approved -> EXECUTING; rejected -> NEEDS_REVIEW (a human re-examines the cause).
  AWAITING_APPROVAL: ['EXECUTING', 'NEEDS_REVIEW', 'ESCALATED'],
  EXECUTING: ['VERIFYING', 'ESCALATED'],
  // Not recovered: back to planning for the next ladder rung, or escalate.
  // RESOLVED is reached only from here, with a human closure record.
  VERIFYING: ['RESOLVED', 'PLANNING', 'ESCALATED'],
  // Reopened when recovery did not hold; the original closure stays in history.
  RESOLVED: ['ATTRIBUTING'],
  // A human resumes ownership; the escalation stays in history.
  ESCALATED: ['PLANNING'],
} as const satisfies Record<IncidentStatus, readonly IncidentStatus[]>;

export type Next<S extends IncidentStatus> = (typeof TRANSITIONS)[S][number];

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: IncidentStatus,
    readonly to: string,
  ) {
    super(`Invalid transition ${from} -> ${to}`);
  }
}

export function allowed(from: IncidentStatus): readonly IncidentStatus[] {
  return TRANSITIONS[from];
}

export function canTransition(from: IncidentStatus, to: string) {
  return (allowed(from) as readonly string[]).includes(to);
}

export function transition<S extends IncidentStatus>(
  from: S,
  to: Next<S>,
): Next<S>;
export function transition(from: IncidentStatus, to: string): IncidentStatus;
export function transition(from: IncidentStatus, to: string) {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
  return to as IncidentStatus;
}

/** States with no automatic way out: only a human command (reopen, resume) moves them. */
export const HUMAN_ONLY_EXIT: readonly IncidentStatus[] = [
  'RESOLVED',
  'ESCALATED',
];
