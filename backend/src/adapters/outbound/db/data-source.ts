import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { EventRow, Notification, Outbox, Receipt } from './entities.js';
import { PhaseOne1796256000000 } from './initial-migration.js';

export function database(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('Set DATABASE_URL before opening the event store');
  const target = new URL(url);
  for (const key of target.searchParams.keys()) {
    if (key.startsWith('ssl'))
      throw new Error('Configure TLS using DATABASE_CA_FILE or DATABASE_SSL');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  const plaintext = process.env.DATABASE_SSL === 'disable';
  if (plaintext && !local)
    throw new Error('Plaintext connections require a loopback database host');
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
    entities: [EventRow, Receipt, Outbox, Notification],
    migrations: [PhaseOne1796256000000],
    migrationsTableName: 'cha_bagan_typeorm_migrations',
    synchronize: false,
    installExtensions: false,
    extra: { connectionTimeoutMillis: 10000 },
  });
}
