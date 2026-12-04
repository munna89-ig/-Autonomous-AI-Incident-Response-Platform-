import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { DataSource } from 'typeorm';
import {
  EventRow,
  Notification,
  Outbox,
  Receipt,
  TeamRow,
  UserRow,
} from './entities.js';
import { PhaseOne1796256000000 } from '../../../../typeorm/migrations/initial-migration.js';

import { PhaseOneCatalog1796256001000 } from '../../../../typeorm/migrations/phase-one-catalog.js';
import { UserAuthRbac1796256002000 } from '../../../../typeorm/migrations/user-auth-rbac.js';

export function database(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('Set DATABASE_URL before opening the event store');
  const target = new URL(url);
  for (const key of target.searchParams.keys()) {
    if (key.startsWith('ssl'))
      throw new Error('Configure TLS using DATABASE_CA_FILE or DATABASE_SSL');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  const plaintext = process.env.DATABASE_SSL === 'disable';
  if (
    plaintext &&
    !local &&
    !(target.hostname === 'postgres' && process.env.COMPOSE_LOCAL_DB === '1')
  )
    throw new Error('Plaintext connections require a local database');
  const ca = process.env.DATABASE_CA_FILE;
  return new DataSource({
    type: 'postgres',
    url,
    ssl: plaintext
      ? false
      : {
          rejectUnauthorized: true,
          ...(ca && { ca: readFileSync(ca, 'utf8') }),
        },
    entities: [EventRow, Receipt, Outbox, Notification, TeamRow, UserRow],
    migrations: [
      PhaseOne1796256000000,
      PhaseOneCatalog1796256001000,
      UserAuthRbac1796256002000,
    ],
    migrationsTableName: 'cha_bagan_typeorm_migrations',
    synchronize: false,
    installExtensions: false,
    extra: {
      max: Math.min(Math.max(Number(process.env.DATABASE_POOL_MAX) || 20, 2), 100),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 15_000,
    },
  });
}
