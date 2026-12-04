import { InAppNotifier } from './adapters/driven/notifications/in-app-notifier.adapter.js';
import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TOKENS } from './domain/ports/tokens.js';
import { database } from './adapters/driven/persistence/typeorm.service.js';
import { PostgresStore } from './adapters/driven/persistence/typeorm-audit-store.adapter.js';
import { PostgresCatalog } from './adapters/driven/persistence/catalog-query.adapter.js';
import { JsonFixtureSource } from './adapters/driven/telemetry/fixture-telemetry.adapter.js';
import { SystemClock } from './adapters/driven/clock/system-clock.adapter.js';
import { SimulatedGitOps } from './adapters/driven/remediation/simulated-gitops.adapter.js';
import { adapterConfig } from './config/config.loader.js';
import { RulesReasoner } from './adapters/driven/reasoning/rules.reasoner.js';
import { FaultReasoner } from './adapters/driven/reasoning/fault.reasoner.js';
import { ClaudeReasoner } from './adapters/driven/reasoning/claude.reasoner.js';

@Module({
  providers: [
    { provide: DataSource, useFactory: () => database().initialize() },
    {
      provide: TOKENS.auditStore,
      inject: [DataSource],
      useFactory: (db: DataSource) => new PostgresStore(db),
    },
    {
      provide: TOKENS.queue,
      inject: [DataSource],
      useFactory: (db: DataSource) => new InAppNotifier(db),
    },
    {
      provide: TOKENS.catalog,
      inject: [DataSource],
      useFactory: (db: DataSource) => new PostgresCatalog(db),
    },
    {
      provide: TOKENS.fixtures,
      useFactory: () => ({
        load: (path: string) =>
          new JsonFixtureSource(adapterConfig().fixtureDirectory).load(path),
      }),
    },
    { provide: TOKENS.clock, useClass: SystemClock },
    { provide: TOKENS.remediation, useFactory: () => new SimulatedGitOps() },
    {
      // Reasoning port: rules | llm | fault (REASONING_ADAPTER overrides). Swap by config only.
      provide: TOKENS.reasoner,
      useFactory: () => {
        const c = adapterConfig();
        if (c.reasoning === 'llm') return new ClaudeReasoner();
        if (c.reasoning === 'fault')
          return new FaultReasoner(c.fixtureDirectory);
        if (c.reasoning === 'rules') return new RulesReasoner();
        throw new Error(
          `Unknown reasoning adapter ${c.reasoning}; expected rules, llm or fault`,
        );
      },
    },
  ],
  exports: [
    DataSource,
    TOKENS.auditStore,
    TOKENS.queue,
    TOKENS.catalog,
    TOKENS.fixtures,
    TOKENS.clock,
    TOKENS.remediation,
    TOKENS.reasoner,
  ],
})
export class PersistenceModule implements OnApplicationShutdown {
  constructor(@Inject(DataSource) private readonly db: DataSource) {}
  async onApplicationShutdown() {
    if (this.db.isInitialized) await this.db.destroy();
  }
}
