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
  send(alert: EmailAlert, recipientsOverride?: string[]): Promise<void>;
  recipients?(): string[];
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Sends transactional emails (password resets, onboarding, security notices) to a specific recipient. */
export interface TransactionalMailerPort {
  sendMail(message: MailMessage): Promise<void>;
}
