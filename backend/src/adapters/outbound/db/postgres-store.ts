import { randomUUID } from 'node:crypto';
import { In, IsNull, type DataSource } from 'typeorm';
import type {
  AppendCommand,
  AuditStore,
  NotificationQueue,
} from '../../../domain/events.js';
import { EventRow, Notification, Outbox, Receipt } from './entities.js';

export class PostgresStore implements AuditStore, NotificationQueue {
  constructor(private readonly db: DataSource) {}

  append(command: AppendCommand) {
    const {
      stream,
      expectedVersion,
      key,
      fingerprint,
      events,
      messages,
      result,
    } = command;
    if (!stream || !key || !fingerprint || !events.length)
      throw new Error('Invalid append command');
    return this.db.transaction(async (tx) => {
      // Serializes the first append too, when no stream row exists to lock.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        stream,
      ]);
      const receipt = await tx.findOneBy(Receipt, { stream, key });
      if (receipt) {
        if (receipt.fingerprint !== fingerprint)
          throw new Error('Idempotency key reused with different input');
        return receipt.result;
      }
      const last = await tx.findOne(EventRow, {
        where: { stream },
        order: { version: 'DESC' },
        select: { version: true },
      });
      if ((last?.version ?? 0) !== expectedVersion)
        throw new Error('Stream version conflict');
      // Repository.save accepts JSON objects and issues one transaction-scoped batch.
      await tx.save(
        EventRow,
        events.map((event, index) => ({
          ...event,
          stream,
          version: expectedVersion + index + 1,
        })),
        { chunk: 100 },
      );
      if (messages.length) {
        await tx.save(
          Outbox,
          messages.map((message) => ({ ...message, stream, id: randomUUID() })),
        );
      }
      await tx.save(Receipt, { stream, key, fingerprint, result });
      return result;
    });
  }

  read(stream: string) {
    return this.db
      .getRepository(EventRow)
      .find({ where: { stream }, order: { version: 'ASC' } });
  }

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
