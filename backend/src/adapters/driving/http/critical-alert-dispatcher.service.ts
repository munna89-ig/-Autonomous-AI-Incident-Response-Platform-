import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  isValidEmail,
  maskEmailAddress,
} from '../../../domain/entities/user.entity.js';
import {
  emailAlertFor,
  type AlertLevel,
  type OutboxMessage,
} from '../../../domain/notifications/email-alert.js';
import type { Clock } from '../../../domain/ports/driven/clock.port.js';
import type { AlertMailerPort } from '../../../domain/ports/driven/notification.port.js';
import { TOKENS } from '../../../domain/ports/tokens.js';
import { resolveAlertEmailSummary } from '../../driven/notifications/gmail-mailer.adapter.js';

export interface EmailAlertDeliveryRecord {
  id: string;
  at: string;
  level: AlertLevel;
  eventType: string;
  subject: string;
  incidentId: string | null;
  caseId: string | null;
  recipientMasked: string;
  status: 'sent' | 'logged' | 'failed' | 'skipped';
  error?: string;
}

const MAX_RECENT = 30;
const DEDUP_WINDOW_MS = 60_000;

function resolveFrontendBaseUrl(): string {
  const configured =
    process.env.FRONTEND_URL ?? process.env.APP_URL ?? 'http://localhost:3001';
  return configured.trim().replace(/\/+$/, '');
}

function isSyntheticLoadTest(msg: OutboxMessage): boolean {
  const blob = JSON.stringify(msg.payload ?? {});
  return (
    msg.stream.includes('INC-LOAD-TEST') ||
    blob.includes('INC-LOAD-TEST') ||
    blob.includes('load-tester') ||
    blob.includes('load-open-') ||
    blob.includes('load-exec-') ||
    blob.includes('load-agent-')
  );
}

/**
 * Real-time dispatcher for critical human decisions and important platform events.
 * - Non-blocking: fire-and-forget with 3x retry; never blocks HTTP or GLITCH AGENT flows.
 * - Deduplicated per (eventType, entityId) within 60s and automatically skips synthetic load tests.
 * - Records live delivery history exposed to the operator console (/notifications/email/status).
 */
@Injectable()
export class CriticalAlertDispatcher {
  private readonly logger = new Logger(CriticalAlertDispatcher.name);
  private readonly recent: EmailAlertDeliveryRecord[] = [];
  private readonly dedupCache = new Map<string, number>();
  private sentCount = 0;
  private loggedCount = 0;
  private failedCount = 0;
  private seq = 0;

  constructor(
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Optional()
    @Inject(TOKENS.alertMailer)
    private readonly alertMailer?: AlertMailerPort,
  ) {}

  private record(entry: EmailAlertDeliveryRecord): void {
    this.recent.unshift(entry);
    if (this.recent.length > MAX_RECENT) {
      this.recent.length = MAX_RECENT;
    }
    if (entry.status === 'sent') this.sentCount += 1;
    else if (entry.status === 'logged') this.loggedCount += 1;
    else if (entry.status === 'failed') this.failedCount += 1;
  }

  private maskTargets(override?: string[]): string {
    const targets =
      override && override.length > 0
        ? override
        : this.alertMailer?.recipients?.() ?? resolveAlertEmailSummary().recipients;
    if (!targets.length) return 'console-log';
    return targets.map(maskEmailAddress).join(', ');
  }

  /**
   * Fire-and-forget critical/important event alert notification.
   */
  notifyEvent(msg: OutboxMessage): void {
    if (isSyntheticLoadTest(msg)) return;
    const alert = emailAlertFor(msg, { appBaseUrl: resolveFrontendBaseUrl() });
    if (!alert) return;

    const dedupKey = `${msg.type}:${alert.caseId ?? alert.incidentId ?? msg.stream}`;
    const nowMs = this.clock.now().getTime();
    const prev = this.dedupCache.get(dedupKey);
    if (prev !== undefined && nowMs - prev < DEDUP_WINDOW_MS) {
      return;
    }
    this.dedupCache.set(dedupKey, nowMs);
    if (this.dedupCache.size > 200) {
      for (const [k, ts] of this.dedupCache) {
        if (nowMs - ts >= DEDUP_WINDOW_MS) this.dedupCache.delete(k);
      }
    }

    void this.deliver(msg.type, alert).catch(() => undefined);
  }

  async sendTestAlert(input: {
    actor: string;
    recipient?: string;
  }): Promise<EmailAlertDeliveryRecord> {
    const recipient = input.recipient?.trim();
    if (recipient && !isValidEmail(recipient)) {
      throw new Error('Please provide a valid email address');
    }
    const msg: OutboxMessage = {
      stream: 'self-heal/TEST',
      type: 'self_heal.test_alert',
      payload: {
        actor: input.actor,
        triggeredAt: this.clock.now().toISOString(),
        message: 'Live GLITCH AGENT email notification pipeline verification',
      },
    };
    const alert = emailAlertFor(msg, { appBaseUrl: resolveFrontendBaseUrl() });
    if (!alert) {
      throw new Error('Unable to compose test alert email');
    }
    return this.deliver(
      msg.type,
      alert,
      recipient ? [recipient] : undefined,
    );
  }

  private async deliver(
    eventType: string,
    alert: NonNullable<ReturnType<typeof emailAlertFor>>,
    recipientsOverride?: string[],
  ): Promise<EmailAlertDeliveryRecord> {
    const id = `MAIL-${(++this.seq).toString().padStart(4, '0')}`;
    const at = this.clock.now().toISOString();
    const recipientMasked = this.maskTargets(recipientsOverride);
    const summary = resolveAlertEmailSummary();

    if (!summary.enabled) {
      const rec: EmailAlertDeliveryRecord = {
        id,
        at,
        level: alert.level,
        eventType,
        subject: alert.subject,
        incidentId: alert.incidentId,
        caseId: alert.caseId ?? null,
        recipientMasked: 'disabled',
        status: 'skipped',
        error: 'ALERT_EMAIL_ENABLED=false',
      };
      this.record(rec);
      return rec;
    }

    if (!this.alertMailer) {
      this.logger.warn(
        `[ALERT EMAIL LOGGED — Gmail OAuth not configured] ${alert.subject}`,
      );
      const rec: EmailAlertDeliveryRecord = {
        id,
        at,
        level: alert.level,
        eventType,
        subject: alert.subject,
        incidentId: alert.incidentId,
        caseId: alert.caseId ?? null,
        recipientMasked,
        status: 'logged',
      };
      this.record(rec);
      return rec;
    }

    let lastReason = '';
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await this.alertMailer.send(alert, recipientsOverride);
        this.logger.log(
          `Critical alert email sent (${recipientMasked}): ${alert.subject}`,
        );
        const rec: EmailAlertDeliveryRecord = {
          id,
          at,
          level: alert.level,
          eventType,
          subject: alert.subject,
          incidentId: alert.incidentId,
          caseId: alert.caseId ?? null,
          recipientMasked,
          status: 'sent',
        };
        this.record(rec);
        return rec;
      } catch (err) {
        lastReason = err instanceof Error ? err.message : String(err);
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 400 * attempt));
        }
      }
    }

    this.logger.error(
      `Critical alert email failed after 3 attempts (${lastReason}): ${alert.subject}`,
    );
    const failedRec: EmailAlertDeliveryRecord = {
      id,
      at,
      level: alert.level,
      eventType,
      subject: alert.subject,
      incidentId: alert.incidentId,
      caseId: alert.caseId ?? null,
      recipientMasked,
      status: 'failed',
      error: lastReason.slice(0, 200),
    };
    this.record(failedRec);
    return failedRec;
  }

  getStatus() {
    const summary = resolveAlertEmailSummary();
    return {
      enabled: summary.enabled,
      configured: Boolean(this.alertMailer) && summary.configured,
      provider: this.alertMailer ? 'gmail-oauth' : summary.provider,
      recipientsMasked: summary.recipients.map(maskEmailAddress),
      sentCount: this.sentCount,
      loggedCount: this.loggedCount,
      failedCount: this.failedCount,
      recent: this.recent.slice(0, 15),
    };
  }
}
