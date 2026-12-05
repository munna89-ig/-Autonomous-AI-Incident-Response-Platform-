import { Logger } from '@nestjs/common';
import { In, IsNull, type DataSource } from 'typeorm';
import type {
  AlertMailerPort,
  NotificationQueue,
} from '../../../domain/ports/driven/notification.port.js';
import {
  emailAlertFor,
  type EmailAlert,
} from '../../../domain/notifications/email-alert.js';
import { Notification, Outbox } from '../persistence/entities.js';
export class InAppNotifier implements NotificationQueue {
  constructor(
    private readonly db: DataSource,
    private readonly mailer?: AlertMailerPort,
  ) {}
  async deliverPending(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('Invalid delivery batch size');
    const alerts: EmailAlert[] = [];
    const count = await this.db.transaction(async (tx) => {
      const batch = await tx
        .getRepository(Outbox)
        .createQueryBuilder('m')
        .where({ deliveredAt: IsNull() })
        .orderBy('m.id', 'ASC')
        .take(limit)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      if (!batch.length) return 0;
      await tx.save(
        Notification,
        batch.map(({ id, stream, type, payload }) => ({
          messageId: id,
          stream,
          type,
          payload,
        })),
      );
      await tx.update(
        Outbox,
        { id: In(batch.map((m) => m.id)) },
        { deliveredAt: new Date() },
      );
      if (this.mailer) {
        const appBaseUrl = process.env.FRONTEND_URL ?? process.env.APP_URL;
        for (const m of batch) {
          const alert = emailAlertFor(m, { appBaseUrl });
          if (alert) alerts.push(alert);
        }
      }
      return batch.length;
    });
    // Email only after the commit, so a rolled-back batch never sends mail.
    // A mail failure is logged and never blocks in-app delivery.
    await this.sendAlerts(alerts);
    return count;
  }

  private async sendAlerts(alerts: EmailAlert[]) {
    for (const alert of alerts) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await this.mailer!.send(alert);
          Logger.log(`Alert email sent: ${alert.subject}`, 'InAppNotifier');
          break;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          if (attempt === 3)
            Logger.error(
              `Alert email failed after 3 attempts (${reason}): ${alert.subject}`,
              'InAppNotifier',
            );
          else await new Promise((r) => setTimeout(r, 500 * attempt));
        }
      }
    }
  }
}
