import { EntitySchema } from 'typeorm';
import type { Fields } from '../../../domain/events.js';

export const schema = 'cha_bagan_ops';

export const EventRow = new EntitySchema<{
  stream: string;
  version: number;
  type: string;
  payload: Fields;
  recordedAt: Date;
}>({
  name: 'StoredEvent',
  tableName: 'events',
  schema,
  columns: {
    stream: { type: 'text', primary: true },
    version: { type: 'integer', primary: true },
    type: { type: 'text' },
    payload: { type: 'jsonb' },
    recordedAt: { name: 'recorded_at', type: 'timestamptz', createDate: true },
  },
});

export const Receipt = new EntitySchema<{
  stream: string;
  key: string;
  fingerprint: string;
  result: Fields;
}>({
  name: 'IdempotencyReceipt',
  tableName: 'idempotency_keys',
  schema,
  columns: {
    stream: { type: 'text', primary: true },
    key: { type: 'text', primary: true },
    fingerprint: { type: 'text' },
    result: { type: 'jsonb' },
  },
});

export const Outbox = new EntitySchema<{
  id: string;
  stream: string;
  type: string;
  payload: Fields;
  deliveredAt: Date | null;
}>({
  name: 'OutboxMessage',
  tableName: 'outbox',
  schema,
  columns: {
    id: { type: 'uuid', primary: true },
    stream: { type: 'text' },
    type: { type: 'text' },
    payload: { type: 'jsonb' },
    deliveredAt: { name: 'delivered_at', type: 'timestamptz', nullable: true },
  },
});

export const Notification = new EntitySchema<{
  messageId: string;
  stream: string;
  type: string;
  payload: Fields;
}>({
  name: 'InAppNotification',
  tableName: 'notifications',
  schema,
  columns: {
    messageId: { name: 'message_id', type: 'uuid', primary: true },
    stream: { type: 'text' },
    type: { type: 'text' },
    payload: { type: 'jsonb' },
  },
});
