import { In, IsNull, type DataSource } from 'typeorm';
import type { NotificationQueue } from '../../../domain/ports/driven/notification.port.js';
import { Notification, Outbox } from '../persistence/entities.js';
export class InAppNotifier implements NotificationQueue {
  constructor(private readonly db: DataSource) {}
  deliverPending(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('Invalid delivery batch size');
    return this.db.transaction(async (tx) => {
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
      return batch.length;
    });
  }
}
