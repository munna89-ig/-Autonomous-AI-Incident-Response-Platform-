import { InAppNotifier } from '../driven/notifications/in-app-notifier.adapter.js';
import {
  adapterConfig,
  sloConfig,
  sloPolicy,
} from '../../config/config.loader.js';
import { evaluateStream } from '../../domain/use-cases/slo-evaluation.js';
import { PostgresCatalog } from '../driven/persistence/catalog-query.adapter.js';
import { seed } from '../../../typeorm/seed.js';
import {
  importFixture,
  replayFixture,
} from '../../domain/use-cases/fixture-history.js';
import { drainOutbox } from './worker/drain-outbox.js';
import { database } from '../driven/persistence/typeorm.service.js';
import { PostgresStore } from '../driven/persistence/typeorm-audit-store.adapter.js';
import { JsonFixtureSource } from '../driven/telemetry/fixture-telemetry.adapter.js';

async function main() {
  const [command, argument, service] = process.argv.slice(2);
  if (
    !['migrate', 'seed', 'import', 'replay', 'evaluate', 'drain'].includes(
      command,
    ) ||
    (['import', 'replay', 'evaluate'].includes(command) && !argument)
  ) {
    throw new Error(
      'Usage: phase1 migrate | seed | import <fixture-relative-path> | replay <stream> | evaluate <stream> [service] | drain',
    );
  }
  const config = adapterConfig();
  const db = await database().initialize();
  try {
    const store = new PostgresStore(db);
    switch (command) {
      case 'seed':
        return await seed(db);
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
      case 'evaluate': {
        const slo = sloConfig();
        const id = service ?? slo.measurementPoint;
        const entry = (await new PostgresCatalog(db).services()).find(
          (s) => s.id === id,
        );
        if (!entry) throw new Error('Unknown service ' + id);
        const objective =
          entry.target_override ?? slo.services[id] ?? entry.initial_target;
        return await evaluateStream(
          store,
          argument,
          sloPolicy(id, Number(objective), entry.on_edge_path),
        );
      }
      case 'drain':
        return { delivered: await drainOutbox(new InAppNotifier(db)) };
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
