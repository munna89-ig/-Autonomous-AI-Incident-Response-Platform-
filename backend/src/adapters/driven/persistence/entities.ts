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

export const TeamRow = new EntitySchema<{
  id: string;
  name: string;
}>({
  name: 'Team',
  tableName: 'teams',
  schema,
  columns: {
    id: { type: 'text', primary: true },
    name: { type: 'text' },
  },
});

export const UserRow = new EntitySchema<{
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  role: string;
  teamId: string | null;
  avatarUrl: string | null;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}>({
  name: 'User',
  tableName: 'users',
  schema,
  columns: {
    id: { type: 'uuid', primary: true },
    fullName: { name: 'full_name', type: 'text' },
    email: { type: 'text' },
    passwordHash: { name: 'password_hash', type: 'text' },
    role: { type: 'text' },
    teamId: { name: 'team_id', type: 'text', nullable: true },
    avatarUrl: { name: 'avatar_url', type: 'text', nullable: true },
    isActive: { name: 'is_active', type: 'boolean' },
    lastLoginAt: { name: 'last_login_at', type: 'timestamptz', nullable: true },
    createdAt: { name: 'created_at', type: 'timestamptz', createDate: true },
    updatedAt: { name: 'updated_at', type: 'timestamptz', updateDate: true },
  },
});

export const PasswordResetTokenRow = new EntitySchema<{
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}>({
  name: 'PasswordResetToken',
  tableName: 'password_reset_tokens',
  schema,
  columns: {
    id: { type: 'uuid', primary: true },
    userId: { name: 'user_id', type: 'uuid' },
    tokenHash: { name: 'token_hash', type: 'text' },
    expiresAt: { name: 'expires_at', type: 'timestamptz' },
    usedAt: { name: 'used_at', type: 'timestamptz', nullable: true },
    createdAt: { name: 'created_at', type: 'timestamptz', createDate: true },
  },
});
