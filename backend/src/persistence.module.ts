import { InAppNotifier } from './adapters/driven/notifications/in-app-notifier.adapter.js';
import {
  gmailMailerFromEnv,
  transactionalMailerFromEnv,
} from './adapters/driven/notifications/gmail-mailer.adapter.js';
import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TOKENS } from './domain/ports/tokens.js';
import { database } from './adapters/driven/persistence/typeorm.service.js';
import { PostgresStore } from './adapters/driven/persistence/typeorm-audit-store.adapter.js';
import { PostgresCatalog } from './adapters/driven/persistence/catalog-query.adapter.js';
import { JsonFixtureSource } from './adapters/driven/telemetry/fixture-telemetry.adapter.js';
import { SystemClock } from './adapters/driven/clock/system-clock.adapter.js';
import { SimulatedGitOps } from './adapters/driven/remediation/simulated-gitops.adapter.js';
import { LocalGitPrRemediation } from './adapters/driven/remediation/git-pr.adapter.js';
import { PostgresUserRepository } from './adapters/driven/persistence/postgres-user-repository.adapter.js';
import { PostgresPasswordResetRepository } from './adapters/driven/persistence/postgres-password-reset.adapter.js';
import { BcryptPasswordHasher } from './adapters/driven/auth/bcrypt-password-hasher.adapter.js';
import { HmacTokenService } from './adapters/driven/auth/hmac-token.adapter.js';
import { FixtureCachingStore } from './adapters/driven/persistence/fixture-cache-store.adapter.js';
import { PostgresTokenRevocationStore } from './adapters/driven/persistence/postgres-token-revocation.adapter.js';
import { NodeAuthCrypto } from './adapters/driven/auth/node-crypto.adapter.js';
import { CriticalAlertDispatcher } from './adapters/driving/http/critical-alert-dispatcher.service.js';
import { adapterConfig } from './config/config.loader.js';

@Module({
  providers: [
    { provide: DataSource, useFactory: () => database().initialize() },
    {
      provide: TOKENS.auditStore,
      inject: [DataSource],
      useFactory: (db: DataSource) =>
        new FixtureCachingStore(new PostgresStore(db)),
    },
    {
      provide: TOKENS.queue,
      inject: [DataSource],
      useFactory: (db: DataSource) =>
        new InAppNotifier(db, gmailMailerFromEnv()),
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
    {
      provide: TOKENS.remediation,
      useFactory: () => {
        const cfg = adapterConfig();
        return cfg.remediation === 'git-pr'
          ? new LocalGitPrRemediation(cfg.remediationGitRepo)
          : new SimulatedGitOps();
      },
    },
    {
      provide: TOKENS.users,
      inject: [DataSource],
      useFactory: (db: DataSource) => new PostgresUserRepository(db),
    },
    {
      provide: TOKENS.passwordResets,
      inject: [DataSource],
      useFactory: (db: DataSource) => new PostgresPasswordResetRepository(db),
    },
    { provide: TOKENS.hasher, useFactory: () => new BcryptPasswordHasher() },
    {
      provide: TOKENS.tokens,
      inject: [DataSource],
      useFactory: (db: DataSource) =>
        new HmacTokenService(
          undefined,
          undefined,
          new PostgresTokenRevocationStore(db),
        ),
    },
    { provide: TOKENS.authCrypto, useFactory: () => new NodeAuthCrypto() },
    {
      provide: TOKENS.mailer,
      useFactory: () => transactionalMailerFromEnv(),
    },
    {
      provide: TOKENS.alertMailer,
      useFactory: () => gmailMailerFromEnv(),
    },
    CriticalAlertDispatcher,
  ],
  exports: [
    DataSource,
    TOKENS.auditStore,
    TOKENS.queue,
    TOKENS.catalog,
    TOKENS.fixtures,
    TOKENS.clock,
    TOKENS.remediation,
    TOKENS.users,
    TOKENS.passwordResets,
    TOKENS.hasher,
    TOKENS.tokens,
    TOKENS.authCrypto,
    TOKENS.mailer,
    TOKENS.alertMailer,
    CriticalAlertDispatcher,
  ],
})
export class PersistenceModule implements OnApplicationShutdown {
  constructor(@Inject(DataSource) private readonly db: DataSource) {}
  async onApplicationShutdown() {
    if (this.db.isInitialized) await this.db.destroy();
  }
}
