import { describe, expect, it } from 'vitest';
import { emailAlertFor } from '../../../src/domain/notifications/email-alert.js';

const msg = (type: string, payload: Record<string, any>) => ({
  stream: 'incident/INC-abc123',
  type,
  payload,
});

describe('emailAlertFor', () => {
  it('emails a SEV-1 incident as CRITICAL', () => {
    const a = emailAlertFor(
      msg('incident.opened', { incidentId: 'INC-1', severity: 'SEV-1' }),
    );
    expect(a?.level).toBe('CRITICAL');
    expect(a?.subject).toContain('INC-1');
  });

  it('does not email SEV-2/SEV-3 incidents', () => {
    expect(
      emailAlertFor(msg('incident.opened', { severity: 'SEV-2' })),
    ).toBeNull();
    expect(
      emailAlertFor(msg('severity.changed', { from: 'SEV-1', to: 'SEV-3' })),
    ).toBeNull();
  });

  it('emails a severity raise to SEV-1', () => {
    expect(
      emailAlertFor(msg('severity.changed', { from: 'SEV-2', to: 'SEV-1' }))
        ?.level,
    ).toBe('CRITICAL');
  });

  it.each([
    ['incident.escalated', 'HIGH'],
    ['incident.approval_timeout_escalated', 'HIGH'],
    ['approval.requested', 'ACTION_REQUIRED'],
    ['review.requested', 'ACTION_REQUIRED'],
    ['incident.reopened', 'ACTION_REQUIRED'],
  ])(
    'emails %s as %s, taking the incident id from the stream',
    (type, level) => {
      const a = emailAlertFor(msg(type, { reason: 'x' }));
      expect(a?.level).toBe(level);
      expect(a?.incidentId).toBe('INC-abc123');
    },
  );

  it('ignores routine messages', () => {
    for (const t of [
      'incident.updated',
      'action.dispatch',
      'recovery.verified',
    ])
      expect(emailAlertFor(msg(t, {}))).toBeNull();
  });
});
