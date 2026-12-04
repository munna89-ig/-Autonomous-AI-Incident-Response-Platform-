import { InAppNotifier } from '../../src/adapters/driven/notifications/in-app-notifier.adapter.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { database } from '../../src/adapters/driven/persistence/typeorm.service.js';
import {
  EventRow,
  Notification,
  Outbox,
  Receipt,
} from '../../src/adapters/driven/persistence/entities.js';
import { PostgresStore } from '../../src/adapters/driven/persistence/typeorm-audit-store.adapter.js';
import type { AppendCommand } from '../../src/domain/events.js';

// Run against a dedicated test database. The outbox worker drains pending messages.
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl)
  throw new Error(
    'Set TEST_DATABASE_URL to a dedicated PostgreSQL test database',
  );
const db = database(testUrl);
const store = new PostgresStore(db);
const queue = new InAppNotifier(db);
beforeAll(async () => {
  await db.initialize();
  await db.runMigrations();
});
afterAll(async () => {
  if (db.isInitialized) await db.destroy();
});

it('serializes duplicate appends and delivers one durable in-app message', async () => {
  const stream = randomUUID();
  const command: AppendCommand = {
    stream,
    expectedVersion: 0,
    key: 'budget',
    fingerprint: 'test-1',
    events: [{ type: 'budget.consumed', payload: { units: 12 } }],
    messages: [{ type: 'budget.changed', payload: { units: 12 } }],
    result: { remaining: 88 },
  };
  expect(
    await Promise.all([store.append(command), store.append(command)]),
  ).toEqual([command.result, command.result]);
  expect(await store.read(stream)).toMatchObject([
    { version: 1, type: 'budget.consumed', payload: { units: 12 } },
  ]);
  await expect(
    store.append({ ...command, fingerprint: 'changed' }),
  ).rejects.toThrow(/reused/);
  await expect(store.append({ ...command, key: 'new' })).rejects.toThrow(
    /version conflict/,
  );
  await Promise.all([queue.deliverPending(100), queue.deliverPending(100)]);
  expect(await db.getRepository(Notification).countBy({ stream })).toBe(1);
  expect(await db.getRepository(Outbox).countBy({ stream })).toBe(1);
  expect(await db.getRepository(Receipt).countBy({ stream })).toBe(1);
});

it('rolls back state and receipt when enqueue fails', async () => {
  const stream = randomUUID();
  await expect(
    store.append({
      stream,
      expectedVersion: 0,
      key: 'k',
      fingerprint: 'f',
      events: [{ type: 'incident.detected', payload: {} }],
      messages: [{ type: 'bad\u0000message', payload: {} }],
      result: {},
    }),
  ).rejects.toThrow();
  for (const table of [EventRow, Receipt, Outbox] as const) {
    expect(await db.manager.countBy(table.options.name, { stream })).toBe(0);
  }
});
