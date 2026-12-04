import { InAppNotifier } from '../driven/notifications/in-app-notifier.adapter.js';
import { gmailMailerFromEnv } from '../driven/notifications/gmail-mailer.adapter.js';
import {
  adapterConfig,
  attributionConfig,
  gitChangesConfig,
  sloConfig,
  sloPolicy,
} from '../../config/config.loader.js';
import { attributeStream } from '../../domain/use-cases/attribution.js';
import { GitHistoryChanges } from '../driven/change-events/git-history.adapter.js';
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
    ![
      'migrate',
      'seed',
      'import',
      'replay',
      'evaluate',
      'attribute',
      'drain',
    ].includes(command) ||
    (['import', 'replay', 'evaluate', 'attribute'].includes(command) &&
      !argument)
  ) {
    throw new Error(
      'Usage: phase1 migrate | seed | import <fixture-relative-path> | replay <stream> | evaluate <stream> [service] | attribute <stream> | drain',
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
      case 'attribute': {
        const slo = sloConfig();
        const catalog = new PostgresCatalog(db);
        const [services, objects] = await Promise.all([
          catalog.services(),
          catalog.controlPlaneObjects(),
        ]);
        const id = service ?? slo.measurementPoint;
        const entry = services.find((s) => s.id === id);
        if (!entry) throw new Error('Unknown service ' + id);
        const objective =
          entry.target_override ?? slo.services[id] ?? entry.initial_target;
        const git =
          config.changeEvents === 'git' ? gitChangesConfig() : undefined;
        return await attributeStream(
          {
            store,
            changes: git
              ? new GitHistoryChanges(git.repo, git.paths)
              : undefined,
          },
          argument,
          {
            sloPolicy: sloPolicy(id, Number(objective), entry.on_edge_path),
            catalog: {
              services: new Map(
                services.map((s) => [
                  s.id,
                  { team: s.team, onEdgePath: s.on_edge_path },
                ]),
              ),
              objects: Object.fromEntries(
                objects.map((o) => [o.id, o.service]),
              ),
            },
            policy: attributionConfig(),
            link: (stream, _kind, ref) =>
              `/attribution/evidence?stream=${encodeURIComponent(stream)}&id=${encodeURIComponent(ref)}`,
          },
        );
      }
      case 'drain':
        return {
          delivered: await drainOutbox(
            new InAppNotifier(db, gmailMailerFromEnv()),
          ),
        };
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
