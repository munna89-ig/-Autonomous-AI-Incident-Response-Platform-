import { readFile } from 'node:fs/promises';
import {
  importFixture,
  replayFixture,
} from '../../application/fixture-history.js';
import { drainOutbox } from '../../application/outbox.js';
import { database } from '../outbound/db/data-source.js';
import { PostgresStore } from '../outbound/db/postgres-store.js';
import { JsonFixtureSource } from '../outbound/fixtures/file-source.js';

async function main() {
  const [command, argument] = process.argv.slice(2);
  if (
    !['migrate', 'import', 'replay', 'drain'].includes(command) ||
    (['import', 'replay'].includes(command) && !argument)
  ) {
    throw new Error(
      'Usage: phase1 migrate | import <fixture-relative-path> | replay <stream> | drain',
    );
  }
  const config = JSON.parse(
    await readFile(process.env.PHASE1_CONFIG ?? 'config/phase1.json', 'utf8'),
  );
  if (
    config.adapters?.auditStore !== 'postgres-typeorm' ||
    config.adapters.fixtureSource !== 'compact-json' ||
    config.adapters.notification !== 'in-app'
  )
    throw new Error('Unsupported Phase 1 adapter selection');
  const db = await database().initialize();
  try {
    const store = new PostgresStore(db);
    switch (command) {
      case 'migrate':
        return { applied: (await db.runMigrations()).map((m) => m.name) };
      case 'import':
        return await importFixture(
          new JsonFixtureSource(config.fixtureDirectory),
          store,
          argument,
        );
      case 'replay':
        return await replayFixture(store, argument);
      case 'drain':
        return { delivered: await drainOutbox(store) };
    }
  } finally {
    await db.destroy();
  }
}

try {
  console.log(JSON.stringify(await main()));
} catch (error) {
  // QueryFailedError may include a complete batch of telemetry in its query parameters.
  console.error(
    error instanceof Error
      ? error.message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[database URL]')
      : 'Phase 1 command failed',
  );
  process.exitCode = 1;
}
