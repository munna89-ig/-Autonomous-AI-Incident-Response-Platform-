import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { TOKENS } from './domain/ports/tokens.js';
import { PersistenceModule } from './persistence.module.js';
import { ReasoningModule } from './reasoning.module.js';
import { ObservabilityModule } from './observability.module.js';
import { FsSourceInspectorAdapter } from './adapters/driven/self-heal/source-context.adapter.js';
import { LiveRuntimeMitigatorAdapter } from './adapters/driven/self-heal/runtime-mitigation.adapter.js';
import { TempWorktreePatchSandboxAdapter } from './adapters/driven/self-heal/patch-sandbox.adapter.js';
import { SelfHealCoordinator } from './adapters/driving/http/self-heal.coordinator.js';
import { SelfHealEventBus } from './adapters/driving/http/self-heal-bus.service.js';
import { GlobalBackendSelfHealFilter } from './adapters/driving/http/filters/backend-error.filter.js';
import { SelfHealController } from './adapters/driving/http/controllers/self-heal.controller.js';

@Module({
  imports: [PersistenceModule, ReasoningModule, ObservabilityModule],
  controllers: [SelfHealController],
  providers: [
    {
      provide: TOKENS.sourceInspector,
      useFactory: () => new FsSourceInspectorAdapter(),
    },
    {
      provide: TOKENS.runtimeMitigator,
      inject: [DataSource],
      useFactory: (db: DataSource) => new LiveRuntimeMitigatorAdapter(db),
    },
    {
      provide: TOKENS.patchSandbox,
      useFactory: () => new TempWorktreePatchSandboxAdapter(),
    },
    SelfHealEventBus,
    SelfHealCoordinator,
    {
      provide: APP_FILTER,
      useClass: GlobalBackendSelfHealFilter,
    },
  ],
  exports: [
    TOKENS.sourceInspector,
    TOKENS.runtimeMitigator,
    TOKENS.patchSandbox,
    SelfHealEventBus,
    SelfHealCoordinator,
  ],
})
export class SelfHealModule {}
