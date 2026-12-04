import type { Fields } from '../../entities/audit-event.entity.js';
import type { EmailAlert } from '../../notifications/email-alert.js';
export interface NotificationQueue {
  deliverPending(limit: number): Promise<number>;
}
export interface NotificationPort {
  deliver(messageId: string, topic: string, payload: Fields): Promise<void>;
}
/** Sends an out-of-band alert to the on-call human (e.g. email). */
export interface AlertMailerPort {
  send(alert: EmailAlert): Promise<void>;
}
