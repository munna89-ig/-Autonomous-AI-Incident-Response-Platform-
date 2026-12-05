import { describe, expect, it, vi } from 'vitest';
import { emailAlertFor } from '../../../src/domain/notifications/email-alert.js';
import { CriticalAlertDispatcher } from '../../../src/adapters/driving/http/critical-alert-dispatcher.service.js';
import {
  gmailMailerFromEnv,
  resolveAlertEmailSummary,
} from '../../../src/adapters/driven/notifications/gmail-mailer.adapter.js';
import type { AlertMailerPort } from '../../../src/domain/ports/driven/notification.port.js';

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
    expect(a?.html).toContain('CRITICAL');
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
    ['kill_switch.engaged', 'CRITICAL'],
    ['kill_switch.released', 'IMPORTANT'],
    ['self_heal.commit_staged', 'ACTION_REQUIRED'],
    ['self_heal.patch_awaiting_approval', 'ACTION_REQUIRED'],
    ['self_heal.awaiting_approval', 'ACTION_REQUIRED'],
    ['self_heal.post_push_error_auto_healed', 'CRITICAL'],
    ['self_heal.source_patched', 'IMPORTANT'],
    ['self_heal.rolled_back', 'HIGH'],
    ['self_heal.escalated', 'HIGH'],
    ['self_heal.prompt_injection_blocked', 'HIGH'],
  ])(
    'emails %s as %s with HTML and action link',
    (type, level) => {
      const a = emailAlertFor(msg(type, { reason: 'x', caseId: 'SH-1234' }), {
        appBaseUrl: 'http://localhost:3001',
      });
      expect(a?.level).toBe(level);
      expect(a?.incidentId).toBe('INC-abc123');
      expect(a?.html).toContain('GLITCH AGENT');
      expect(a?.actionUrl).toMatch(/^http:\/\/localhost:3001\//);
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

describe('CriticalAlertDispatcher', () => {
  it('delivers critical alerts via AlertMailerPort, deduplicates bursts, skips load tests, and sends test emails', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const mailer: AlertMailerPort = {
      send,
      recipients: () => ['oncall@chabagan.ops'],
    };
    const clock = { now: () => new Date('2026-12-05T07:40:00Z') };
    const prevFlag = process.env.ALERT_EMAIL_ENABLED;
    process.env.ALERT_EMAIL_ENABLED = 'true';
    try {
      const dispatcher = new CriticalAlertDispatcher(clock, mailer);

      // Load test traffic must be ignored
      dispatcher.notifyEvent({
        stream: 'incident/INC-LOAD-TEST',
        type: 'incident.opened',
        payload: { incidentId: 'INC-LOAD-TEST', severity: 'SEV-1' },
      });
      expect(send).not.toHaveBeenCalled();

      // Critical commit awaiting approval triggers once (dedup within 60s)
      dispatcher.notifyEvent({
        stream: 'self-heal/SH-999',
        type: 'self_heal.commit_staged',
        payload: { caseId: 'SH-999', severity: 'SEV-2' },
      });
      dispatcher.notifyEvent({
        stream: 'self-heal/SH-999',
        type: 'self_heal.commit_staged',
        payload: { caseId: 'SH-999', severity: 'SEV-2' },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(send).toHaveBeenCalledTimes(1);

      // Explicit test alert email with recipient override
      const testDelivery = await dispatcher.sendTestAlert({
        actor: 'sre@chabagan.ops',
        recipient: 'judge@example.com',
      });
      expect(testDelivery.status).toBe('sent');
      expect(testDelivery.recipientMasked).toBe('ju***@example.com');
      expect(send).toHaveBeenCalledTimes(2);
      expect(dispatcher.getStatus().sentCount).toBe(2);
    } finally {
      if (prevFlag === undefined) delete process.env.ALERT_EMAIL_ENABLED;
      else process.env.ALERT_EMAIL_ENABLED = prevFlag;
    }
  });

  it('falls back to GMAIL_USER when ALERT_EMAIL_TO is an empty string from docker-compose', () => {
    const env = {
      ALERT_EMAIL_ENABLED: 'true',
      ALERT_EMAIL_TO: '',
      GMAIL_USER: 'ops@example.com',
      GMAIL_CLIENT_ID: 'cid',
      GMAIL_CLIENT_SECRET: 'csec',
      GMAIL_REFRESH_TOKEN: 'rtok',
    };
    const summary = resolveAlertEmailSummary(env);
    expect(summary.configured).toBe(true);
    expect(summary.provider).toBe('gmail-oauth');
    expect(summary.recipients).toEqual(['ops@example.com']);
    expect(gmailMailerFromEnv(env)?.recipients()).toEqual(['ops@example.com']);
  });
});
