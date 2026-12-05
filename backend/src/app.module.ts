import { Module } from '@nestjs/common';
import { AppController } from './adapters/driving/http/controllers/app.controller.js';
import { AppService } from './app.service.js';

import { PersistenceModule } from './persistence.module.js';
import { HealthController } from './adapters/driving/http/controllers/health.controller.js';
import { CatalogController } from './adapters/driving/http/controllers/catalog.controller.js';
import { TelemetryController } from './adapters/driving/http/controllers/telemetry.controller.js';
import { AuditController } from './adapters/driving/http/controllers/audit.controller.js';
import { SloController } from './adapters/driving/http/controllers/slo.controller.js';
import { CorrelationController } from './adapters/driving/http/controllers/correlation.controller.js';
import { AttributionController } from './adapters/driving/http/controllers/attribution.controller.js';
import { IncidentsController } from './adapters/driving/http/controllers/incidents.controller.js';
import { AgentController } from './adapters/driving/http/controllers/agent.controller.js';
import { MetaController } from './adapters/driving/http/controllers/meta.controller.js';
import { AuthController } from './adapters/driving/http/controllers/auth.controller.js';
import { NotificationsController } from './adapters/driving/http/controllers/notifications.controller.js';
import { TelemetryModule } from './telemetry.module.js';
import { ReasoningModule } from './reasoning.module.js';
import { ObservabilityModule } from './observability.module.js';
import { SelfHealModule } from './self-heal.module.js';
@Module({
  imports: [
    PersistenceModule,
    TelemetryModule,
    ReasoningModule,
    ObservabilityModule,
    SelfHealModule,
  ],
  controllers: [
    AppController,
    HealthController,
    CatalogController,
    TelemetryController,
    AuditController,
    SloController,
    CorrelationController,
    AttributionController,
    IncidentsController,
    AgentController,
    MetaController,
    AuthController,
    NotificationsController,
  ],
  providers: [AppService],
})
export class AppModule {}
