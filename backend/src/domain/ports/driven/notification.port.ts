import type { Fields } from '../../entities/audit-event.entity.js';
export interface NotificationQueue {
  deliverPending(limit: number): Promise<number>;
}
export interface NotificationPort {
  deliver(messageId: string, topic: string, payload: Fields): Promise<void>;
}
