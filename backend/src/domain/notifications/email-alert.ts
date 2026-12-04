import type { Fields, Json } from '../entities/audit-event.entity.js';
import { INCIDENT_PREFIX } from '../incident/incident.js';

/**
 * Which outbox messages warrant waking a human by email (Section 3 / Section 11):
 * - SEV-1: user-visible burn above the page threshold (on open or on a severity change)
 * - human decision needed: approval requested, review requested, incident reopened
 * - automatic handling stopped: any escalation, including an approval timeout
 * Everything else stays in-app only, so email does not cause alert fatigue.
 */
export type AlertLevel = 'CRITICAL' | 'HIGH' | 'ACTION_REQUIRED';

export interface EmailAlert {
  level: AlertLevel;
  incidentId: string | null;
  subject: string;
  text: string;
}

export interface OutboxMessage {
  stream: string;
  type: string;
  payload: Fields;
}

const str = (v: Json | undefined) =>
  v === undefined || v === null
    ? ''
    : typeof v === 'string'
      ? v
      : JSON.stringify(v);

function incidentOf(m: OutboxMessage) {
  const fromPayload = str(m.payload.incidentId);
  if (fromPayload) return fromPayload;
  return m.stream.startsWith(INCIDENT_PREFIX)
    ? m.stream.slice(INCIDENT_PREFIX.length)
    : null;
}

function classify(
  m: OutboxMessage,
): { level: AlertLevel; headline: string; action: string } | null {
  const p = m.payload;
  switch (m.type) {
    case 'incident.opened':
      return p.severity === 'SEV-1'
        ? {
            level: 'CRITICAL',
            headline: 'SEV-1 incident detected',
            action:
              'User-visible error budget is burning above the page threshold.',
          }
        : null;
    case 'severity.changed':
      return p.to === 'SEV-1'
        ? {
            level: 'CRITICAL',
            headline: 'Incident raised to SEV-1',
            action: 'Severity was raised to SEV-1.',
          }
        : null;
    case 'incident.escalated':
    case 'incident.approval_timeout_escalated':
      return {
        level: 'HIGH',
        headline: 'Incident escalated - a human owns the outcome',
        action:
          'Automatic handling has stopped. Review the evidence and resume ownership or close.',
      };
    case 'approval.requested':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'Approval required',
        action:
          'A recovery action is waiting for human approval before it can execute.',
      };
    case 'review.requested':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'Human review required',
        action:
          'The platform declined to act on the evidence. A human must review the attribution or plan.',
      };
    case 'incident.reopened':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'Incident reopened - needs review',
        action:
          'Recovery did not hold. The prior attribution needs human review before re-planning.',
      };
    default:
      return null;
  }
}

export function emailAlertFor(m: OutboxMessage): EmailAlert | null {
  const c = classify(m);
  if (!c) return null;
  const incidentId = incidentOf(m);
  const subject = `[CHA-BAGAN OPS][${c.level}] ${c.headline}${incidentId ? ` - ${incidentId}` : ''}`;
  const details = Object.entries(m.payload)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `  ${k}: ${str(v).slice(0, 500)}`);
  const text = [
    c.headline,
    '',
    c.action,
    '',
    `Incident: ${incidentId ?? 'n/a'}`,
    `Event:    ${m.type}`,
    `Level:    ${c.level}`,
    '',
    'Details:',
    ...(details.length ? details : ['  (none)']),
    '',
    '-- CHA-BAGAN OPS AI',
  ].join('\n');
  return { level: c.level, incidentId, subject, text };
}
