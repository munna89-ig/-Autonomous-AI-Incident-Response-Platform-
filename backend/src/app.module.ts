import { Module } from '@nestjs/common';
import { AppController } from './adapters/driving/http/controllers/app.controller.js';
import { AppService } from './app.service.js';

import { PersistenceModule } from './persistence.module.js';
import { HealthController } from './adapters/driving/http/controllers/health.controller.js';
import { CatalogController } from './adapters/driving/http/controllers/catalog.controller.js';
import { TelemetryController } from './adapters/driving/http/controllers/telemetry.controller.js';
import { AuditController } from './adapters/driving/http/controllers/audit.controller.js';
import { SloController } from './adapters/driving/http/controllers/slo.controller.js';
@Module({
  imports: [PersistenceModule],
  controllers: [
    AppController,
    HealthController,
    CatalogController,
    TelemetryController,
    AuditController,
    SloController,
  ],
  providers: [AppService],
})
export class AppModule {}
